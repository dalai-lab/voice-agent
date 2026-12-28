#!/usr/bin/env python3
"""Local WAV-replay sandbox that runs the exact production voice pipeline components.

Reuses helpers directly from `api.services.pipecat.run_pipeline`,
`api.services.pipecat.pipeline_builder`, `api.services.pipecat.service_factory`,
and `pipecat` so any future edits to the codebase are automatically reflected.

Example usage:
    PYTHONPATH=/Users/arnav/Internship/voice-agent \
    /Users/arnav/Internship/voice-agent/.tmp-venv-313/bin/python \
    scripts/wav_pipeline_sandbox.py \
      --wav "/Users/arnav/Downloads/user (21).wav" \
      --sarvam-key "$SARVAM_API_KEY"

    # With overrides (without editing any files):
    ... --override allow_transcription_fallback=true --override user_turn_stop_timeout=3.0
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
import time
import wave
from pathlib import Path
from types import SimpleNamespace
from typing import Any

# Ensure repo root is on sys.path and safe sandbox defaults exist for module-level imports
REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))
os.environ.setdefault("DATABASE_URL", "postgresql+asyncpg://sandbox:sandbox@localhost/sandbox")
os.environ.setdefault("REDIS_URL", "redis://localhost:6379/0")
os.environ.setdefault("ENVIRONMENT", "test")

from loguru import logger

from api.services.pipecat.audio_config import AudioConfig
from api.services.pipecat.pipeline_builder import (
    build_pipeline,
    create_pipeline_components,
    create_pipeline_task,
)
from api.services.pipecat.pipeline_metrics_aggregator import PipelineMetricsAggregator
from api.services.pipecat.run_pipeline import (
    _create_non_realtime_user_turn_start_strategies,
    _create_non_realtime_user_turn_stop_strategies,
    _resolve_dynamic_noise_floor_tracker,
    _resolve_user_turn_stop_timeout,
    _resolve_vad_params,
)
from api.services.pipecat.service_factory import create_stt_service, stt_uses_external_turns
from api.services.pipecat.worker_runner import run_pipeline_worker
from pipecat.audio.vad.silero import SileroVADAnalyzer
from pipecat.frames.frames import (
    BotStartedSpeakingFrame,
    BotStoppedSpeakingFrame,
    CancelFrame,
    Frame,
    InputAudioRawFrame,
    InterimTranscriptionFrame,
    LLMContextFrame,
    OutputAudioRawFrame,
    StartFrame,
    TranscriptionFrame,
    TTSSpeakFrame,
    UserStartedSpeakingFrame,
    UserStoppedSpeakingFrame,
    VADUserStartedSpeakingFrame,
    VADUserStoppedSpeakingFrame,
)
from pipecat.processors.aggregators.llm_response_universal import (
    LLMAssistantAggregatorParams,
    LLMContextAggregatorPair,
    LLMUserAggregatorParams,
)
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor
from pipecat.services.llm_service import LLMService
from pipecat.tests import MockLLMService, MockTTSService
from pipecat.transports.base_input import BaseInputTransport
from pipecat.transports.base_output import BaseOutputTransport
from pipecat.transports.base_transport import BaseTransport, TransportParams
from pipecat.turns.user_mute import (
    CallbackUserMuteStrategy,
    FunctionCallUserMuteStrategy,
    MuteUntilFirstBotCompleteUserMuteStrategy,
)
from pipecat.turns.user_turn_strategies import UserTurnStrategies


# Snapshot of workflow 150 (v27) settings for instant local reproduction
WF150_DEFAULT_CONFIG: dict[str, Any] = {
    "general": {
        "max_call_duration_seconds": 900,
        "max_user_idle_timeout_seconds": 7.0,
        "enable_dtmf": False,
        "turn_start_strategy": "min_words",
        "turn_start_min_words": 2,
        "turn_stop_strategy": "turn_analyzer",
        "turn_silence_timeout_secs": 0.5,
        "smart_turn_stop_secs": 0.8,
        "vad_min_volume": 0.35,
        "vad_confidence": 0.7,
        "vad_start_secs": 0.1,
        "vad_stop_secs": 0.25,
        "user_turn_stop_timeout": 2.0,
        "boost_affirmations": True,
        "allow_transcription_fallback": False,
        "dynamic_noise_floor": True,
        "dynamic_noise_floor_margin": 0.15,
        "dynamic_noise_floor_min": 0.15,
        "dynamic_noise_floor_max": 0.55,
        "enable_asymmetric_vad": True,
        "asymmetric_speaking_volume_boost": 0.15,
        "asymmetric_speaking_start_secs": 0.28,
        "asymmetric_speaking_confidence_boost": 0.12,
    },
    "stt": {
        "provider": "sarvam",
        "model": "saaras:v4-legacy",
        "language": "unknown",
        "mode": "transcribe",
        "high_vad_sensitivity": False,
        "start_speech_volume_threshold": -42.0,
        "positive_speech_threshold": 0.65,
        "min_speech_frames": 1,
    },
}


class SandboxInputTransport(BaseInputTransport):
    """In-process BaseInputTransport that feeds WAV frames through Pipecat's real VAD loop."""

    def __init__(self, params: TransportParams, **kwargs):
        super().__init__(params, **kwargs)

    async def start(self, frame: StartFrame):
        await super().start(frame)
        await self.set_transport_ready(frame)


class SandboxOutputTransport(BaseOutputTransport):
    """In-process BaseOutputTransport that simulates playback pacing + BotStarted/StoppedSpeaking."""

    def __init__(self, params: TransportParams, **kwargs):
        super().__init__(params, **kwargs)

    async def start(self, frame: StartFrame):
        await super().start(frame)
        await self.set_transport_ready(frame)

    async def write_audio_frame(self, frame: OutputAudioRawFrame) -> bool:
        return True


class SandboxTransport(BaseTransport):
    """Minimal BaseTransport wrapping SandboxInputTransport and SandboxOutputTransport."""

    def __init__(self, params: TransportParams):
        super().__init__()
        self._input = SandboxInputTransport(params)
        self._output = SandboxOutputTransport(params)

    def input(self) -> SandboxInputTransport:
        return self._input

    def output(self) -> SandboxOutputTransport:
        return self._output


class EventTracer(FrameProcessor):
    """Non-intrusive tap that logs exact timestamps of VAD, STT, Turn, Bot, and LLM frames."""

    def __init__(self, stage: str, t0: float, events: list[tuple[float, str, str]]):
        super().__init__()
        self._stage = stage
        self._t0 = t0
        self._events = events

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        dt = time.monotonic() - self._t0
        tag = None
        detail = ""
        if isinstance(frame, VADUserStartedSpeakingFrame):
            tag = "VAD_START"
        elif isinstance(frame, VADUserStoppedSpeakingFrame):
            tag = "VAD_STOP"
        elif isinstance(frame, TranscriptionFrame):
            tag = "TRANSCRIPT_FINAL"
            detail = f"{frame.text!r} (lang={getattr(frame, 'language', None)})"
        elif isinstance(frame, InterimTranscriptionFrame):
            tag = "TRANSCRIPT_INTERIM"
            detail = f"{frame.text!r}"
        elif isinstance(frame, UserStartedSpeakingFrame):
            tag = "USER_TURN_START"
        elif isinstance(frame, UserStoppedSpeakingFrame):
            tag = "USER_TURN_STOP"
        elif isinstance(frame, BotStartedSpeakingFrame):
            tag = "BOT_START"
        elif isinstance(frame, BotStoppedSpeakingFrame):
            tag = "BOT_STOP"
        elif isinstance(frame, LLMContextFrame) and self._stage == "pre_llm":
            tag = "LLM_TRIGGERED"
            msgs = frame.context.messages if hasattr(frame, "context") else []
            last = msgs[-1] if msgs else {}
            detail = f"last_msg={last}"

        if tag:
            line = f"[{dt:6.2f}s] [{self._stage:8s}] {tag:18s} {detail}".rstrip()
            print(line, flush=True)
            self._events.append((dt, f"{self._stage}:{tag}", detail))

        await self.push_frame(frame, direction)


def _parse_override(raw: str) -> tuple[str, Any]:
    if "=" not in raw:
        raise ValueError(f"Invalid --override '{raw}', expected key=value")
    key, val = raw.split("=", 1)
    key = key.strip()
    val = val.strip()
    low = val.lower()
    if low == "true":
        return key, True
    if low == "false":
        return key, False
    if low in ("null", "none"):
        return key, None
    try:
        if "." in val:
            return key, float(val)
        return key, int(val)
    except ValueError:
        return key, val


def _build_user_config(stt_cfg: dict[str, Any], api_key: str) -> Any:
    stt_ns = SimpleNamespace(
        provider=stt_cfg.get("provider", "sarvam"),
        model=stt_cfg.get("model", "saaras:v4-legacy"),
        language=stt_cfg.get("language", "unknown"),
        mode=stt_cfg.get("mode", "transcribe"),
        api_key=api_key,
        high_vad_sensitivity=stt_cfg.get("high_vad_sensitivity", False),
        start_speech_volume_threshold=stt_cfg.get("start_speech_volume_threshold"),
        positive_speech_threshold=stt_cfg.get("positive_speech_threshold"),
        min_speech_frames=stt_cfg.get("min_speech_frames"),
        keywords=stt_cfg.get("keywords"),
    )
    return SimpleNamespace(
        stt=stt_ns,
        is_realtime=False,
        realtime=None,
    )


async def run_sandbox(args: argparse.Namespace) -> None:
    cfg = json.loads(json.dumps(WF150_DEFAULT_CONFIG))
    if args.settings:
        loaded = json.loads(Path(args.settings).read_text())
        if "general" in loaded:
            cfg["general"].update(loaded["general"])
        if "stt" in loaded:
            cfg["stt"].update(loaded["stt"])
        elif "model_overrides" in loaded:
            stt_override = (
                loaded.get("model_overrides", {})
                .get("byok", {})
                .get("pipeline", {})
                .get("stt", {})
            )
            cfg["stt"].update(stt_override)

    for ov in args.override or []:
        k, v = _parse_override(ov)
        if k.startswith("stt."):
            cfg["stt"][k[4:]] = v
        else:
            cfg["general"][k] = v

    api_key = args.sarvam_key or os.environ.get("SARVAM_API_KEY", "")
    if not api_key:
        raise SystemExit("Sarvam API key required via --sarvam-key or SARVAM_API_KEY")

    with wave.open(args.wav, "rb") as w:
        sr = w.getframerate()
        ch = w.getnchannels()
        raw = w.readframes(w.getnframes())
    duration = len(raw) / (2 * ch * sr)
    print(f"=== WAV Sandbox: {args.wav} ({sr} Hz, {ch} ch, {duration:.2f}s) ===", flush=True)
    print(f"=== General Config: {json.dumps(cfg['general'])} ===", flush=True)
    print(f"=== STT Config:     {json.dumps({k: v for k, v in cfg['stt'].items() if k != 'api_key'})} ===", flush=True)

    run_configs = cfg["general"]
    user_config = _build_user_config(cfg["stt"], api_key)
    audio_config = AudioConfig(
        transport_in_sample_rate=sr,
        transport_out_sample_rate=16000,
        pipeline_sample_rate=16000,
        vad_sample_rate=sr,
    )

    dynamic_noise_tracker = _resolve_dynamic_noise_floor_tracker(run_configs)
    user_vad_analyzer = SileroVADAnalyzer(
        params=_resolve_vad_params(run_configs),
        dynamic_tracker=dynamic_noise_tracker,
    )
    transport = SandboxTransport(
        TransportParams(
            audio_in_enabled=True,
            audio_in_sample_rate=sr,
            audio_out_enabled=True,
            audio_out_sample_rate=16000,
            vad_analyzer=user_vad_analyzer,
        )
    )

    stt = create_stt_service(user_config, audio_config=audio_config)
    tts = MockTTSService(mock_audio_duration_ms=200)
    llm_steps = [
        MockLLMService.create_text_chunks(text=f"Mock LLM reply #{i}")
        for i in range(1, 20)
    ]
    llm: LLMService = MockLLMService(mock_steps=llm_steps, chunk_delay=0.005)

    uses_external_turns = stt_uses_external_turns(user_config)
    user_turn_stop_timeout = _resolve_user_turn_stop_timeout(
        run_configs, uses_external_turns=uses_external_turns
    )
    user_turn_strategies = UserTurnStrategies(
        start=_create_non_realtime_user_turn_start_strategies(
            run_configs, uses_external_turns=uses_external_turns
        ),
        stop=_create_non_realtime_user_turn_stop_strategies(
            run_configs, uses_external_turns=uses_external_turns, stack_tier="standard"
        ),
    )

    user_mute_strategies = []
    if not args.no_first_bot_mute:
        user_mute_strategies.append(MuteUntilFirstBotCompleteUserMuteStrategy())
    user_mute_strategies.append(FunctionCallUserMuteStrategy())

    audio_buffer, context = create_pipeline_components(audio_config)
    context.add_message({"role": "system", "content": "You are a helpful test agent."})

    aggregator_pair = LLMContextAggregatorPair(
        context,
        assistant_params=LLMAssistantAggregatorParams(),
        user_params=LLMUserAggregatorParams(
            user_turn_strategies=user_turn_strategies,
            user_mute_strategies=user_mute_strategies,
            user_turn_stop_timeout=user_turn_stop_timeout,
            vad_analyzer=user_vad_analyzer,
        ),
    )
    user_agg = aggregator_pair.user()
    assistant_agg = aggregator_pair.assistant()

    t0 = time.monotonic()
    events: list[tuple[float, str, str]] = []
    pre_stt_tracer = EventTracer("pre_stt", t0, events)
    pre_llm_tracer = EventTracer("pre_llm", t0, events)
    post_stt_tracer = EventTracer("post_stt", t0, events)

    # Wire exact production pipeline components + lightweight tracers
    from pipecat.pipeline.pipeline import Pipeline

    pipeline = Pipeline(
        [
            transport.input(),
            pre_stt_tracer,
            stt,
            post_stt_tracer,
            user_agg,
            pre_llm_tracer,
            llm,
            tts,
            transport.output(),
            assistant_agg,
        ]
    )

    @user_agg.event_handler("on_user_turn_started")
    async def _on_start(_agg, strat):
        dt = time.monotonic() - t0
        print(f"[{dt:6.2f}s] [agg     ] USER_TURN_STARTED ({strat.__class__.__name__})", flush=True)

    @user_agg.event_handler("on_user_turn_stopped")
    async def _on_stop(_agg, strat, *rest):
        dt = time.monotonic() - t0
        print(f"[{dt:6.2f}s] [agg     ] USER_TURN_STOPPED ({strat.__class__.__name__})", flush=True)

    task = create_pipeline_task(pipeline, audio_config)

    async def feed_wav():
        await asyncio.sleep(1.0)
        if args.greeting:
            print(f"[{time.monotonic()-t0:6.2f}s] [sandbox ] Queuing greeting: {args.greeting!r}", flush=True)
            await task.queue_frames([TTSSpeakFrame(args.greeting)])
            await asyncio.sleep(0.5)

        chunk_bytes = int(sr * 0.02) * 2 * ch
        pace = 0.02 / max(0.1, args.speed)
        for i in range(0, len(raw), chunk_bytes):
            await transport.input().push_audio_frame(
                InputAudioRawFrame(
                    audio=raw[i : i + chunk_bytes],
                    sample_rate=sr,
                    num_channels=ch,
                )
            )
            await asyncio.sleep(pace)

        await asyncio.sleep(3.5)
        await task.queue_frame(CancelFrame())

    await asyncio.gather(run_pipeline_worker(task), feed_wav())

    llm_hits = [e for e in events if e[1] == "pre_llm:LLM_TRIGGERED"]
    finals = [e for e in events if e[1] == "post_stt:TRANSCRIPT_FINAL"]
    print("\n=== SANDBOX SUMMARY ===", flush=True)
    print(f"Final transcripts ({len(finals)}): {[e[2] for e in finals]}", flush=True)
    print(f"LLM triggers      ({len(llm_hits)}): {[(round(e[0], 2), e[2]) for e in llm_hits]}", flush=True)


def main():
    parser = argparse.ArgumentParser(description="Local WAV replay sandbox for Talkar voice pipeline")
    parser.add_argument("--wav", required=True, help="Path to input WAV file")
    parser.add_argument("--settings", help="Optional JSON settings file (from get_workflow_settings)")
    parser.add_argument("--sarvam-key", help="Sarvam API key (or set SARVAM_API_KEY)")
    parser.add_argument("--override", action="append", help="Override config key=value (e.g. allow_transcription_fallback=true or stt.high_vad_sensitivity=true)")
    parser.add_argument("--greeting", default="", help="Optional greeting text to speak before feeding WAV")
    parser.add_argument("--no-first-bot-mute", action="store_true", help="Disable MuteUntilFirstBotCompleteUserMuteStrategy")
    parser.add_argument("--speed", type=float, default=1.0, help="Playback speed multiplier (default 1.0)")
    args = parser.parse_args()
    asyncio.run(run_sandbox(args))


if __name__ == "__main__":
    main()
