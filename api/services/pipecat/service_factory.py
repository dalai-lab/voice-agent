from functools import wraps
from typing import TYPE_CHECKING, Any
from urllib.parse import urlencode, urlparse, urlunparse

import aiohttp
from api.constants import MPS_API_URL
from api.errors.failure import (
    ErrorSource,
    annotate_failure_metadata,
    classify_exception,
    log_failure,
)
from api.services.configuration.options import (
    DEEPGRAM_FLUX_MODELS,
    DEEPGRAM_FLUX_MULTILINGUAL_LANGUAGE_OPTIONS,
    SARVAM_V2_VOICES,
    SARVAM_V3_VOICES,
    SARVAM_V4_VOICES,
    SARVAM_V4_DEFAULT_VOICE_MAP,
)
from api.services.configuration.registry import ServiceProviders
from api.services.pipecat.gemini_json_schema_adapter import (
    DograhGeminiJSONSchemaAdapter,
)
from api.services.pipecat.minimax_tts import MiniMaxOwnedSessionTTSService
from api.utils.url_security import validate_user_configured_service_url
from fastapi import HTTPException
from loguru import logger

from pipecat.services.assemblyai.stt import AssemblyAISTTService, AssemblyAISTTSettings
from pipecat.services.aws.llm import AWSBedrockLLMService, AWSBedrockLLMSettings
from pipecat.services.azure.llm import AzureLLMService, AzureLLMSettings
from pipecat.services.azure.stt import AzureSTTService, AzureSTTSettings
from pipecat.services.azure.tts import AzureTTSService, AzureTTSSettings
from pipecat.services.cartesia.stt import CartesiaSTTService, CartesiaSTTSettings
from pipecat.services.cartesia.tts import (
    CartesiaTTSService,
    CartesiaTTSSettings,
    GenerationConfig,
)
from pipecat.services.cartesia.turns.stt import CartesiaTurnsSTTService
from pipecat.services.deepgram.flux.stt import (
    DeepgramFluxSTTService,
    DeepgramFluxSTTSettings,
)
from pipecat.services.deepgram.stt import DeepgramSTTService, DeepgramSTTSettings
from pipecat.services.deepgram.tts import DeepgramTTSService, DeepgramTTSSettings
from pipecat.services.dograh.flux.stt import DograhFluxSTTService
from pipecat.services.dograh.llm import DograhLLMService
from pipecat.services.dograh.stt import DograhSTTService, DograhSTTSettings
from pipecat.services.dograh.tts import DograhTTSService, DograhTTSSettings
from pipecat.services.elevenlabs.stt import (
    CommitStrategy,
    ElevenLabsRealtimeSTTService,
    ElevenLabsRealtimeSTTSettings,
)
from pipecat.services.elevenlabs.tts import ElevenLabsTTSService, ElevenLabsTTSSettings
from pipecat.services.gladia.stt import GladiaSTTService, GladiaSTTSettings
from pipecat.services.google.llm import GoogleLLMService, GoogleLLMSettings
from pipecat.services.google.stt import GoogleSTTService, GoogleSTTSettings
from pipecat.services.google.tts import GoogleTTSService, GoogleTTSSettings
from pipecat.services.google.vertex.llm import (
    GoogleVertexLLMService,
    GoogleVertexLLMSettings,
)
from pipecat.services.groq.llm import GroqLLMService, GroqLLMSettings
from pipecat.services.huggingface.llm import (
    HuggingFaceLLMService,
    HuggingFaceLLMSettings,
)
from pipecat.services.huggingface.stt import (
    HuggingFaceSTTService,
    HuggingFaceSTTSettings,
)
from pipecat.services.inworld.tts import InworldTTSService, InworldTTSSettings
from pipecat.services.lmnt.tts import LmntTTSService, LmntTTSSettings
from pipecat.services.minimax.llm import MiniMaxLLMService
from pipecat.services.minimax.tts import MiniMaxTTSSettings
from pipecat.services.openai._constants import OPENAI_SAMPLE_RATE
from pipecat.services.openai.base_llm import OpenAILLMSettings
from pipecat.services.openai.llm import OpenAILLMService
from pipecat.services.openai.stt import (
    OpenAISTTService,
    OpenAISTTSettings,
)
from pipecat.services.openai.tts import OpenAITTSService, OpenAITTSSettings
from pipecat.services.openrouter.llm import OpenRouterLLMService, OpenRouterLLMSettings
from pipecat.services.rime.tts import RimeTTSService, RimeTTSSettings
from pipecat.services.sarvam.llm import (
    SarvamLLMService as BaseSarvamLLMService,
    SarvamLLMSettings,
)
from pipecat.services.sarvam.stt import (
    SarvamSTTService as BaseSarvamSTTService,
    SarvamSTTSettings,
)
from pipecat.services.sarvam.tts import SarvamTTSService, SarvamTTSSettings
from pipecat.services.smallest.stt import SmallestSTTService, SmallestSTTSettings
from pipecat.services.smallest.tts import (
    SmallestTTSService as BaseSmallestTTSService,
    SmallestTTSSettings,
)
from pipecat.services.speaches.llm import SpeachesLLMService, SpeachesLLMSettings
from pipecat.services.speaches.stt import SpeachesSTTService, SpeachesSTTSettings
from pipecat.services.speaches.tts import SpeachesTTSService, SpeachesTTSSettings
from pipecat.services.speechmatics.stt import (
    SpeechmaticsSTTService,
    SpeechmaticsSTTSettings,
)
from pipecat.services.xai.tts import XAITTSService, XAIWebsocketTTSSettings
from pipecat.transcriptions.language import Language
from pipecat.utils.text.xml_function_tag_filter import XMLFunctionTagFilter

if TYPE_CHECKING:
    from api.schemas.ai_model_configuration import EffectiveAIModelConfiguration
    from api.services.pipecat.audio_config import AudioConfig


def _report_service_factory_failures(
    source: ErrorSource,
    *,
    config_section: str | None = None,
    provider_argument: int | None = None,
):
    """Classify constructor failures and tag successful services for ErrorFrames."""

    def decorator(factory):
        @wraps(factory)
        def wrapped(*args, **kwargs):
            provider = None
            if config_section:
                user_config = args[0] if args else kwargs.get("user_config")
                config = getattr(user_config, config_section, None)
                provider = getattr(config, "provider", None)
            elif provider_argument is not None:
                if len(args) > provider_argument:
                    provider = args[provider_argument]
                else:
                    provider = kwargs.get("provider")

            provider_value = getattr(provider, "value", provider)
            error_owner = (
                "operator" if str(provider_value).lower() == "dograh" else "user"
            )
            try:
                service = factory(*args, **kwargs)
            except Exception as exc:
                log_failure(
                    classify_exception(
                        exc,
                        source=source,
                        provider=provider,
                        error_owner=error_owner,
                    )
                )
                raise

            return annotate_failure_metadata(
                service,
                source=source,
                provider=provider,
                error_owner=error_owner,
            )

        return wrapped

    return decorator


DEEPGRAM_FLUX_LANGUAGE_HINTS = {
    "de": Language.DE,
    "en": Language.EN,
    "es": Language.ES,
    "fr": Language.FR,
    "hi": Language.HI,
    "it": Language.IT,
    "ja": Language.JA,
    "nl": Language.NL,
    "pt": Language.PT,
    "ru": Language.RU,
}


def dograh_stt_uses_flux_language(language: str | None) -> bool:
    language = language or "multi"
    return language in DEEPGRAM_FLUX_MULTILINGUAL_LANGUAGE_OPTIONS


def _resolve_elevenlabs_stt_language(
    language_code: str | None,
) -> Language | str | None:
    if not language_code or language_code == "auto":
        return None
    try:
        return Language(language_code)
    except ValueError:
        return language_code


def _elevenlabs_websocket_url(base_url: str) -> str:
    """Normalize an ElevenLabs API base URL for WebSocket clients."""
    base_url = base_url.strip()
    parsed = urlparse(base_url)
    if not parsed.netloc:
        return base_url.rstrip("/")

    websocket_scheme = {
        "http": "ws",
        "https": "wss",
    }.get(parsed.scheme, parsed.scheme)
    return urlunparse(
        parsed._replace(
            scheme=websocket_scheme,
            path=parsed.path.rstrip("/"),
        )
    )


def _elevenlabs_realtime_stt_host(base_url: str) -> str:
    """Return the host/path prefix Pipecat's ElevenLabs realtime STT expects.

    Pipecat's realtime STT service builds
    ``wss://{host}/v1/speech-to-text/realtime`` internally, so remove the scheme
    from the same normalized WebSocket URL used by ElevenLabs TTS. Preserve
    netloc (including optional ports) and any path prefix used by BYOK proxies.
    """
    websocket_url = _elevenlabs_websocket_url(base_url)
    parsed = urlparse(websocket_url)
    if parsed.netloc:
        path = parsed.path
        return f"{parsed.netloc}{path}" if path else parsed.netloc
    return websocket_url


def stt_uses_external_turns(user_config) -> bool:
    if user_config.stt.provider == ServiceProviders.DEEPGRAM.value:
        return user_config.stt.model in DEEPGRAM_FLUX_MODELS
    if user_config.stt.provider == ServiceProviders.DOGRAH.value:
        return dograh_stt_uses_flux_language(getattr(user_config.stt, "language", None))
    if user_config.stt.provider == ServiceProviders.CARTESIA.value:
        return user_config.stt.model == "ink-2"
    return False


class DograhGoogleLLMService(GoogleLLMService):
    adapter_class = DograhGeminiJSONSchemaAdapter


class DograhGoogleVertexLLMService(GoogleVertexLLMService):
    adapter_class = DograhGeminiJSONSchemaAdapter


def _validate_runtime_service_url(url: str, field_name: str) -> None:
    try:
        validate_user_configured_service_url(
            url,
            field_name=field_name,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e


def _extract_clean_setting(config_obj: Any, attr_name: str, caster: Any) -> Any:
    val = getattr(config_obj, attr_name, None)
    if val is None or val == "":
        return None
    if isinstance(val, float) and val != val:  # NaN check
        return None
    try:
        return caster(val)
    except (ValueError, TypeError):
        return None


AFFIRMATION_KEYTERMS: list[str] = [
    "yes",
    "no",
    "yeah",
    "correct",
    "yep",
    "nope",
    "sure",
    "okay",
]


import base64
import json
import time
from contextlib import asynccontextmanager

from pipecat.frames.frames import (
    FunctionCallsFromLLMInfoFrame,
    LLMTextFrame,
    TTSAudioRawFrame,
    TTSStoppedFrame,
)
from pipecat.metrics.metrics import LLMTokenUsage
from pipecat.processors.aggregators.llm_context import LLMContext
from pipecat.processors.frame_processor import FrameDirection
from pipecat.services.llm_service import FunctionCallFromLLM
from pipecat.services.settings import assert_given
from pipecat.utils.tracing.service_decorators import traced_llm


class SarvamSTTService(BaseSarvamSTTService):
    """Sarvam STT service with debug and latency tracing."""

    Settings = BaseSarvamSTTService.Settings

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self._debug_speech_start_time = None
        self._debug_speech_stop_time = None

    async def _handle_message(self, message):
        msg_type = type(message).__name__
        if msg_type.startswith("Realtime"):
            if msg_type == "RealtimeVadSpeechStart":
                self._debug_speech_start_time = time.monotonic()
                logger.debug("[DEBUG-TRACE: STT] Realtime User STARTED speaking (VAD)")
            elif msg_type == "RealtimeVadSpeechEnd":
                self._debug_speech_stop_time = time.monotonic()
                dur = (
                    ((self._debug_speech_stop_time - self._debug_speech_start_time) * 1000)
                    if self._debug_speech_start_time
                    else 0
                )
                logger.debug(
                    f"[DEBUG-TRACE: STT] Realtime User STOPPED speaking (VAD, duration={dur:.1f}ms)"
                )
            elif msg_type == "RealtimeTranscriptFinal":
                transcript = getattr(message, "text", "")
                lang = getattr(message, "language", "")
                since_stop = (
                    ((time.monotonic() - self._debug_speech_stop_time) * 1000)
                    if self._debug_speech_stop_time
                    else None
                )
                since_str = (
                    f" [transcript received {since_stop:.1f}ms after speech stop]"
                    if since_stop is not None
                    else ""
                )
                logger.debug(
                    f"[DEBUG-TRACE: STT] Realtime Final transcript received{since_str}: '{transcript}' (lang={lang})"
                )
            elif msg_type == "RealtimeTranscriptPartial":
                transcript = getattr(message, "text", "")
                if transcript and transcript.strip():
                    logger.debug(f"[DEBUG-TRACE: STT] Realtime Partial: '{transcript}'")
        elif hasattr(message, "type"):
            if message.type == "events" and hasattr(message, "data"):
                signal = getattr(message.data, "signal_type", None)
                occured_at = getattr(message.data, "occured_at", None)
                if signal == "START_SPEECH":
                    self._debug_speech_start_time = time.monotonic()
                    logger.debug(
                        f"[DEBUG-TRACE: STT] User STARTED speaking (VAD START_SPEECH, occurred_at={occured_at})"
                    )
                elif signal == "END_SPEECH":
                    self._debug_speech_stop_time = time.monotonic()
                    dur = (
                        ((self._debug_speech_stop_time - self._debug_speech_start_time) * 1000)
                        if self._debug_speech_start_time
                        else 0
                    )
                    logger.debug(
                        f"[DEBUG-TRACE: STT] User STOPPED speaking (VAD END_SPEECH, occurred_at={occured_at}, duration={dur:.1f}ms)"
                    )
            elif message.type == "data" and hasattr(message, "data"):
                transcript = getattr(message.data, "transcript", "")
                lang = getattr(message.data, "language_code", "")
                since_stop = (
                    ((time.monotonic() - self._debug_speech_stop_time) * 1000)
                    if self._debug_speech_stop_time
                    else None
                )
                since_str = (
                    f" [transcript received {since_stop:.1f}ms after speech stop]"
                    if since_stop is not None
                    else ""
                )
                logger.debug(
                    f"[DEBUG-TRACE: STT] Final transcript received{since_str}: '{transcript}' (lang={lang})"
                )

        return await super()._handle_message(message)


class SmallestTTSService(BaseSmallestTTSService):
    """Smallest TTS service with debug and latency tracing."""

    Settings = BaseSmallestTTSService.Settings

    async def run_tts(self, text: str, context_id: str):
        t0 = time.monotonic()
        logger.debug(
            f"[DEBUG-TRACE: TTS] run_tts received text ({len(text)} chars): '{text[:80]}' (context_id={context_id})"
        )
        async for frame in super().run_tts(text, context_id):
            yield frame

    async def _receive_messages(self):
        first_audio_seen = False
        t_recv = time.monotonic()
        async for message in self._get_websocket():
            msg = json.loads(message)
            status = msg.get("status")

            if status == "complete":
                first_audio_seen = False
                logger.debug("[DEBUG-TRACE: TTS] Smallest audio synthesis complete")
                await self.stop_all_metrics()
            elif status == "chunk":
                if not first_audio_seen:
                    first_audio_seen = True
                    logger.debug(
                        f"[DEBUG-TRACE: TTS] First audio chunk received from Smallest WebSocket (+{(time.monotonic() - t_recv)*1000:.1f}ms)"
                    )
                await self.stop_ttfb_metrics()
                context_id = self.get_active_audio_context_id()
                frame = TTSAudioRawFrame(
                    audio=base64.b64decode(msg["data"]["audio"]),
                    sample_rate=self.sample_rate,
                    num_channels=1,
                    context_id=context_id,
                )
                await self.append_to_audio_context(context_id, frame)
            elif status == "word_timestamp":
                self._advance_word_timestamp_request(msg.get("request_id"))
                data = msg.get("data", {})
                word = data.get("word")
                start = data.get("start")
                end = data.get("end")
                if word is not None and start is not None:
                    context_id = self.get_active_audio_context_id()
                    await self.add_word_timestamps(
                        [(word, start + self._cumulative_time)], context_id
                    )
                    if end is not None:
                        self._request_end_time = max(self._request_end_time, end)
            elif status == "error":
                context_id = self.get_active_audio_context_id()
                await self.push_frame(TTSStoppedFrame(context_id=context_id))
                await self.stop_all_metrics()
                logger.error(f"[DEBUG-TRACE: TTS] Smallest TTS error: {msg.get('error', msg)}")
                await self.push_error(error_msg=f"Smallest TTS error: {msg.get('error', msg)}")
            else:
                logger.warning(f"{self} unknown message status: {msg}")


class SarvamLLMService(BaseSarvamLLMService):
    """Sarvam LLM service with detailed debug logging and reasoning detection."""

    Settings = BaseSarvamLLMService.Settings

    async def get_chat_completions(self, context: LLMContext):
        t0 = time.monotonic()
        adapter = self.get_llm_adapter()
        messages = (
            adapter.get_messages_for_logging(context)
            if hasattr(adapter, "get_messages_for_logging")
            else []
        )
        last_msg = messages[-1] if messages else {}
        last_role = last_msg.get("role") if isinstance(last_msg, dict) else "?"
        last_content = (
            last_msg.get("content") if isinstance(last_msg, dict) else str(last_msg)
        )

        params_from_context = adapter.get_llm_invocation_params(
            context,
            system_instruction=assert_given(self._settings.system_instruction),
            convert_developer_to_user=not self.supports_developer_role,
        )
        params = self.build_chat_completion_params(params_from_context)
        model = params.get("model")
        temp = params.get("temperature")
        effort = params.get("reasoning_effort")
        tools = params.get("tools")
        tool_names = (
            [t.get("function", {}).get("name") for t in tools]
            if isinstance(tools, list)
            else []
        )

        logger.debug(
            f"[DEBUG-TRACE: LLM] Request START -> model={model}, temp={temp}, "
            f"reasoning_effort={effort}, tools={tool_names}, "
            f"total_messages={len(messages)}, last_role={last_role}, "
            f"last_user_prompt={repr(str(last_content)[:140])}"
        )
        try:
            stream = await super().get_chat_completions(context)
            logger.debug(
                f"[DEBUG-TRACE: LLM] HTTP stream connection response received in {(time.monotonic() - t0)*1000:.1f}ms"
            )
            return stream
        except Exception as e:
            logger.error(
                f"[DEBUG-TRACE: LLM] HTTP stream connection FAILED after {(time.monotonic() - t0)*1000:.1f}ms: {e}"
            )
            raise

    @traced_llm
    async def _process_context(self, context: LLMContext):
        functions_list = []
        arguments_list = []
        tool_id_list = []
        func_idx = 0
        function_name = ""
        arguments = ""
        tool_call_id = ""

        self._pending_node_transition_function_calls = []
        text_generated_signal = False

        await self.start_ttfb_metrics()

        t_start = time.monotonic()
        chunk_stream = await self.get_chat_completions(context)

        @asynccontextmanager
        async def _closing(stream):
            chunk_iter = stream.__aiter__()
            try:
                yield chunk_iter
            finally:
                if hasattr(chunk_iter, "aclose"):
                    await chunk_iter.aclose()
                if hasattr(stream, "close"):
                    await stream.close()
                elif hasattr(stream, "aclose"):
                    await stream.aclose()

        chunk_count = 0
        first_chunk_time = None
        first_content_time = None
        reasoning_chars = 0
        content_chars = 0
        finish_reason = None
        tool_call_chunks = 0
        last_reasoning_log_time = t_start

        async with _closing(chunk_stream) as chunk_iter:
            async for chunk in chunk_iter:
                chunk_count += 1
                now = time.monotonic()
                if first_chunk_time is None:
                    first_chunk_time = now
                    logger.debug(
                        f"[DEBUG-TRACE: LLM] FIRST chunk arrived from Sarvam in {(first_chunk_time - t_start)*1000:.1f}ms (TTFB)"
                    )

                if chunk.usage:
                    cached_tokens = (
                        chunk.usage.prompt_tokens_details.cached_tokens
                        if chunk.usage.prompt_tokens_details
                        else None
                    )
                    reasoning_tokens = (
                        chunk.usage.completion_tokens_details.reasoning_tokens
                        if chunk.usage.completion_tokens_details
                        else None
                    )
                    tokens = LLMTokenUsage(
                        prompt_tokens=chunk.usage.prompt_tokens,
                        completion_tokens=chunk.usage.completion_tokens,
                        total_tokens=chunk.usage.total_tokens,
                        cache_read_input_tokens=cached_tokens,
                        reasoning_tokens=reasoning_tokens,
                    )
                    await self.start_llm_usage_metrics(tokens)

                if chunk.model and self.get_full_model_name() != chunk.model:
                    self.set_full_model_name(chunk.model)

                if chunk.choices is None or len(chunk.choices) == 0:
                    continue

                choice = chunk.choices[0]
                if choice.finish_reason:
                    finish_reason = choice.finish_reason

                delta = choice.delta
                if not delta:
                    continue

                # Check for reasoning tokens/traces (e.g. reasoning_content)
                delta_reasoning = getattr(delta, "reasoning_content", None) or getattr(delta, "reasoning", None)
                if not delta_reasoning and hasattr(delta, "model_extra") and delta.model_extra:
                    delta_reasoning = delta.model_extra.get("reasoning_content") or delta.model_extra.get("reasoning")

                if delta_reasoning:
                    reasoning_chars += len(delta_reasoning)
                    if (now - last_reasoning_log_time) >= 1.5 or chunk_count <= 2:
                        last_reasoning_log_time = now
                        logger.debug(
                            f"[DEBUG-TRACE: LLM: REASONING] Chunk #{chunk_count} (+{(now - t_start)*1000:.1f}ms): "
                            f"accumulated {reasoning_chars} reasoning chars | latest: {repr(delta_reasoning[:60])}"
                        )

                if delta.tool_calls:
                    tool_call_chunks += 1
                    tool_call = delta.tool_calls[0]
                    if tool_call.index != func_idx:
                        functions_list.append(function_name)
                        arguments_list.append(arguments or "{}")
                        tool_id_list.append(tool_call_id)
                        function_name = ""
                        arguments = ""
                        tool_call_id = ""
                        func_idx += 1
                    if tool_call.function and tool_call.function.name:
                        function_name += tool_call.function.name
                        tool_call_id = tool_call.id
                        logger.debug(
                            f"[DEBUG-TRACE: LLM: TOOL CALL] Tool name: '{tool_call.function.name}' (+{(now - t_start)*1000:.1f}ms)"
                        )
                    if tool_call.function and tool_call.function.arguments:
                        arguments += tool_call.function.arguments

                elif delta.content:
                    if first_content_time is None:
                        first_content_time = now
                        await self.stop_ttfb_metrics()
                        logger.debug(
                            f"[DEBUG-TRACE: LLM: FIRST CONTENT CHUNK] (+{(first_content_time - t_start)*1000:.1f}ms from stream start, "
                            f"reasoning_chars_before_content={reasoning_chars}): text={repr(delta.content)}"
                        )
                    content_chars += len(delta.content)
                    text_generated_signal = True
                    await self._push_llm_text(delta.content)

                elif (
                    hasattr(delta, "audio")
                    and delta.audio
                    and delta.audio.get("transcript")
                ):
                    await self.push_frame(LLMTextFrame(delta.audio["transcript"]))

        t_end = time.monotonic()
        total_duration_ms = (t_end - t_start) * 1000
        logger.debug(
            f"[DEBUG-TRACE: LLM] Stream COMPLETED in {total_duration_ms:.1f}ms: "
            f"chunks={chunk_count}, content_chars={content_chars}, reasoning_chars={reasoning_chars}, "
            f"finish_reason={finish_reason}, "
            f"first_content_latency={(first_content_time - t_start)*1000 if first_content_time else -1:.1f}ms, "
            f"tool_call_chunks={tool_call_chunks}"
        )

        if content_chars == 0 and not function_name:
            logger.warning(
                f"[DEBUG-TRACE: LLM] DEAD AIR WARNING: LLM stream produced 0 content text and NO tool calls! "
                f"Total reasoning chars: {reasoning_chars}, finish_reason: {finish_reason}"
            )

        if function_name:
            functions_list.append(function_name)
            arguments_list.append(arguments or "{}")
            tool_id_list.append(tool_call_id)

            function_calls = []
            for function_name, arguments, tool_id in zip(
                functions_list, arguments_list, tool_id_list
            ):
                try:
                    arguments = json.loads(arguments)
                except json.JSONDecodeError:
                    logger.warning(f"{self}: Failed to parse function call arguments: {arguments}")
                    continue
                function_calls.append(
                    FunctionCallFromLLM(
                        context=context,
                        tool_call_id=tool_id,
                        function_name=function_name,
                        arguments=arguments,
                    )
                )

            logger.debug(
                f"[DEBUG-TRACE: LLM] Dispatching function calls: {[fc.function_name for fc in function_calls]}"
            )
            await self.push_frame(
                FunctionCallsFromLLMInfoFrame(function_calls=function_calls),
                direction=FrameDirection.DOWNSTREAM,
            )
            await self._run_or_defer_function_calls(
                function_calls,
                text_generated=text_generated_signal,
            )


@_report_service_factory_failures(ErrorSource.STT, config_section="stt")
def create_stt_service(
    user_config,
    audio_config: "AudioConfig",
    keyterms: list[str] | None = None,
    correlation_id: str | None = None,
    boost_affirmations: bool = True,
    mid_speech_flush_interval_secs: float = 0.0,
    mid_speech_flush_min_words: int = 2,
):
    """Create and return appropriate STT service based on user configuration

    Args:
        user_config: User configuration containing STT settings
        keyterms: Optional list of keyterms for speech recognition boosting
        correlation_id: Correlation ID for tracking
        boost_affirmations: Whether to inject affirmation keyterms ('yes', 'no', etc.)
    """
    if boost_affirmations:
        combined = list(keyterms or [])
        for term in AFFIRMATION_KEYTERMS:
            if term not in combined:
                combined.append(term)
        keyterms = combined

    logger.info(
        f"Creating STT service: provider={user_config.stt.provider}, model={user_config.stt.model}"
    )
    if user_config.stt.provider == ServiceProviders.DEEPGRAM.value:
        # Parse custom keywords and merge with affirmation keyterms
        raw_keywords = getattr(user_config.stt, "keywords", None)
        custom_keyterms = []
        if raw_keywords and str(raw_keywords).strip():
            import re
            for part in str(raw_keywords).split(","):
                clean = part.strip()
                if not clean:
                    continue
                # Strip intensifier suffixes like :2 or :1.5 for Deepgram Nova-3/Flux
                clean = re.sub(r":\d+(\.\d+)?$", "", clean).strip()
                if clean:
                    custom_keyterms.append(clean)

        merged_deepgram_terms = []
        seen_dg = set()
        for term in custom_keyterms + (keyterms or []):
            t_low = term.lower()
            if t_low not in seen_dg:
                seen_dg.add(t_low)
                merged_deepgram_terms.append(term)
        final_deepgram_terms = merged_deepgram_terms[:100]

        if user_config.stt.model in DEEPGRAM_FLUX_MODELS:
            eot_timeout_ms = _extract_clean_setting(user_config.stt, "eot_timeout_ms", int) or 3000
            eot_threshold = _extract_clean_setting(user_config.stt, "eot_threshold", float)
            if eot_threshold is None:
                eot_threshold = 0.7
            eager_eot = _extract_clean_setting(user_config.stt, "eager_eot_threshold", float)
            if eager_eot is None:
                eager_eot = 0.5

            settings_kwargs = {
                "model": user_config.stt.model,
                "eot_timeout_ms": eot_timeout_ms,
                "eot_threshold": eot_threshold,
                "eager_eot_threshold": eager_eot,
                "keyterm": final_deepgram_terms,
            }
            numerals = getattr(user_config.stt, "numerals", None)
            if numerals is not None and numerals != "":
                settings_kwargs["numerals"] = bool(numerals)

            if user_config.stt.model == "flux-general-multi":
                language = getattr(user_config.stt, "language", None)
                language_hint = DEEPGRAM_FLUX_LANGUAGE_HINTS.get(language)
                if language_hint:
                    settings_kwargs["language_hints"] = [language_hint]

            return DeepgramFluxSTTService(
                api_key=user_config.stt.api_key,
                settings=DeepgramFluxSTTSettings(**settings_kwargs),
                should_interrupt=False,  # Let UserAggregator take care of sending InterruptionFrame
                sample_rate=audio_config.transport_in_sample_rate,
            )

        # Other models than flux
        # Use language from user config, defaulting to "multi" for multilingual support
        language = getattr(user_config.stt, "language", None) or "multi"
        endpointing = _extract_clean_setting(user_config.stt, "endpointing", int)
        if endpointing is None:
            endpointing = 100
        profanity = getattr(user_config.stt, "profanity_filter", False)

        settings_kwargs = {
            "language": language,
            "profanity_filter": bool(profanity) if profanity is not None and profanity != "" else False,
            "endpointing": endpointing,
            "model": user_config.stt.model,
            "keyterm": final_deepgram_terms,
        }
        for opt_bool in ("smart_format", "punctuate", "numerals"):
            v = getattr(user_config.stt, opt_bool, None)
            if v is not None and v != "":
                settings_kwargs[opt_bool] = bool(v)

        utt_end = _extract_clean_setting(user_config.stt, "utterance_end_ms", int)
        if utt_end is not None:
            settings_kwargs["utterance_end_ms"] = utt_end

        return DeepgramSTTService(
            api_key=user_config.stt.api_key,
            settings=DeepgramSTTSettings(**settings_kwargs),
            should_interrupt=False,  # Let UserAggregator take care of sending InterruptionFrame
            sample_rate=audio_config.transport_in_sample_rate,
        )
    elif user_config.stt.provider == ServiceProviders.OPENAI.value:
        kwargs = {}
        base_url = getattr(user_config.stt, "base_url", None)
        if base_url:
            _validate_runtime_service_url(base_url, "base_url")
            kwargs["base_url"] = base_url
        return OpenAISTTService(
            api_key=user_config.stt.api_key,
            settings=OpenAISTTSettings(model=user_config.stt.model),
            should_interrupt=False,  # Let UserAggregator own interruption confirmation.
            **kwargs,
        )
    elif user_config.stt.provider == ServiceProviders.GOOGLE.value:
        language = getattr(user_config.stt, "language", None) or "en-US"
        location = getattr(user_config.stt, "location", None) or "global"
        credentials = getattr(user_config.stt, "credentials", None)

        settings_kwargs = {"model": user_config.stt.model}
        try:
            settings_kwargs["languages"] = [Language(language)]
        except ValueError:
            settings_kwargs["language_codes"] = [language]

        return GoogleSTTService(
            credentials=credentials,
            location=location,
            settings=GoogleSTTSettings(**settings_kwargs),
            sample_rate=audio_config.transport_in_sample_rate,
        )
    elif user_config.stt.provider == ServiceProviders.CARTESIA.value:
        if user_config.stt.model == "ink-2":
            return CartesiaTurnsSTTService(
                api_key=user_config.stt.api_key,
                should_interrupt=False,  # Let UserAggregator emit interruption frames.
                sample_rate=audio_config.transport_in_sample_rate,
            )

        language = getattr(user_config.stt, "language", None) or "en"
        return CartesiaSTTService(
            api_key=user_config.stt.api_key,
            settings=CartesiaSTTSettings(
                model=user_config.stt.model,
                language=language,
            ),
            sample_rate=audio_config.transport_in_sample_rate,
        )
    elif user_config.stt.provider == ServiceProviders.DOGRAH.value:
        base_url = MPS_API_URL.replace("http://", "ws://").replace("https://", "wss://")
        language = getattr(user_config.stt, "language", None) or "multi"

        if dograh_stt_uses_flux_language(language):
            # Dograh's Flux proxy only supports multilingual auto-detect and the
            # same language hint subset as Deepgram Flux multilingual.
            settings_kwargs = {
                "model": "flux-general-multi",
                "eot_timeout_ms": 3000,
                "eot_threshold": 0.7,
                "eager_eot_threshold": 0.5,
                "keyterm": keyterms or [],
            }
            language_hint = DEEPGRAM_FLUX_LANGUAGE_HINTS.get(language)
            if language_hint:
                settings_kwargs["language_hints"] = [language_hint]
            return DograhFluxSTTService(
                base_url=base_url,
                api_key=user_config.stt.api_key,
                correlation_id=correlation_id,
                settings=DeepgramFluxSTTSettings(**settings_kwargs),
                should_interrupt=False,  # external turn strategies own interruption
                sample_rate=audio_config.transport_in_sample_rate,
            )

        return DograhSTTService(
            base_url=base_url,
            api_key=user_config.stt.api_key,
            correlation_id=correlation_id,
            settings=DograhSTTSettings(
                model=user_config.stt.model,
                language=language,
            ),
            keyterms=keyterms,
            sample_rate=audio_config.transport_in_sample_rate,
        )
    elif user_config.stt.provider == ServiceProviders.SARVAM.value:
        language = getattr(user_config.stt, "language", None)
        language_mapping = {
            "bn-IN": Language.BN_IN,
            "gu-IN": Language.GU_IN,
            "hi-IN": Language.HI_IN,
            "kn-IN": Language.KN_IN,
            "ml-IN": Language.ML_IN,
            "mr-IN": Language.MR_IN,
            "ta-IN": Language.TA_IN,
            "te-IN": Language.TE_IN,
            "pa-IN": Language.PA_IN,
            "od-IN": Language.OR_IN,
            "en-IN": Language.EN_IN,
            "as-IN": Language.AS_IN,
            "ur-IN": Language.UR_IN,
            "kok-IN": Language.KOK_IN,
            "mai-IN": Language.MAI_IN,
            "sd-IN": Language.SD_IN,
        }
        if not language or language == "unknown":
            pipecat_language = None
        elif language in language_mapping:
            pipecat_language = language_mapping[language]
        else:
            # Unmapped BCP-47 codes pass through; Sarvam accepts them per https://docs.sarvam.ai/api-reference-docs/speech-to-text/transcribe
            pipecat_language = language

        stt_model = user_config.stt.model
        is_vad_supported = stt_model in {
            "saaras:v4",
            "saaras:v4-legacy",
            "saaras:v4-realtime",
            "saaras:v3-realtime",
            "saaras:v3",
        }
        mode = getattr(user_config.stt, "mode", None) or "transcribe"

        # Process custom keywords and merge with affirmation keyterms for saaras:v4
        raw_sarvam_keywords = getattr(user_config.stt, "keywords", None)
        custom_sarvam_terms = []
        if raw_sarvam_keywords and str(raw_sarvam_keywords).strip():
            import re
            for part in str(raw_sarvam_keywords).split(","):
                clean = part.strip()
                if not clean:
                    continue
                # Strip intensifier suffixes like :2 or :1.5 for Sarvam
                clean = re.sub(r":\d+(\.\d+)?$", "", clean).strip()
                if clean:
                    custom_sarvam_terms.append(clean[:64])

        merged_sarvam_terms = []
        seen_sarvam = set()
        for term in custom_sarvam_terms + (keyterms or []):
            t_low = term.lower()
            if t_low not in seen_sarvam:
                seen_sarvam.add(t_low)
                merged_sarvam_terms.append(term[:64])
        final_sarvam_terms = merged_sarvam_terms[:50]

        settings_kwargs: dict[str, Any] = {
            "model": stt_model,
            "language": pipecat_language,
            "high_vad_sensitivity": getattr(user_config.stt, "high_vad_sensitivity", False),
        }

        if is_vad_supported:
            settings_kwargs["mode"] = mode

        if (
            stt_model in {"saaras:v4", "saaras:v4-legacy", "saaras:v4-realtime"}
            and final_sarvam_terms
        ):
            settings_kwargs["keyterms"] = final_sarvam_terms

        # Guard fine-grained VAD parameters to prevent ValueError on models like saarika:v2.5
        if is_vad_supported:
            vol_thresh = getattr(user_config.stt, "start_speech_volume_threshold", None)
            if vol_thresh is not None:
                settings_kwargs["start_speech_volume_threshold"] = float(vol_thresh)

            pos_thresh = getattr(user_config.stt, "positive_speech_threshold", None)
            if pos_thresh is not None:
                settings_kwargs["positive_speech_threshold"] = float(pos_thresh)

            min_frames = getattr(user_config.stt, "min_speech_frames", None)
            if min_frames is not None:
                settings_kwargs["min_speech_frames"] = int(min_frames)

            first_turn_frames = getattr(user_config.stt, "first_turn_min_speech_frames", None)
            if first_turn_frames is not None:
                settings_kwargs["first_turn_min_speech_frames"] = int(first_turn_frames)
            elif min_frames is not None:
                settings_kwargs["first_turn_min_speech_frames"] = int(min_frames)

            min_dur = getattr(user_config.stt, "min_speech_duration_ms", None)
            if min_dur is not None:
                settings_kwargs["min_speech_duration_ms"] = int(min_dur)

            silence_dur = getattr(user_config.stt, "silence_duration_ms", None)
            if silence_dur is not None:
                settings_kwargs["silence_duration_ms"] = int(silence_dur)

        return SarvamSTTService(
            api_key=user_config.stt.api_key,
            settings=SarvamSTTSettings(**settings_kwargs),
            sample_rate=audio_config.transport_in_sample_rate,
            mid_speech_flush_interval_secs=mid_speech_flush_interval_secs,
            mid_speech_flush_min_words=mid_speech_flush_min_words,
        )
    elif user_config.stt.provider == ServiceProviders.SPEACHES.value:
        language = getattr(user_config.stt, "language", None)
        _validate_runtime_service_url(user_config.stt.base_url, "base_url")
        return SpeachesSTTService(
            base_url=user_config.stt.base_url,
            api_key=user_config.stt.api_key or "none",
            settings=SpeachesSTTSettings(
                model=user_config.stt.model,
                language=language,
            ),
            sample_rate=audio_config.transport_in_sample_rate,
        )
    elif user_config.stt.provider == ServiceProviders.HUGGINGFACE.value:
        base_url = (
            getattr(user_config.stt, "base_url", None)
            or "https://router.huggingface.co/hf-inference"
        )
        _validate_runtime_service_url(base_url, "base_url")
        return HuggingFaceSTTService(
            api_key=user_config.stt.api_key,
            base_url=base_url,
            bill_to=getattr(user_config.stt, "bill_to", None),
            settings=HuggingFaceSTTSettings(
                model=user_config.stt.model,
                return_timestamps=getattr(user_config.stt, "return_timestamps", False),
            ),
            sample_rate=audio_config.transport_in_sample_rate,
        )
    elif user_config.stt.provider == ServiceProviders.ASSEMBLYAI.value:
        language = getattr(user_config.stt, "language", None)
        settings_kwargs = {"model": user_config.stt.model, "language": language}
        if keyterms:
            settings_kwargs["keyterms_prompt"] = keyterms
        return AssemblyAISTTService(
            api_key=user_config.stt.api_key,
            settings=AssemblyAISTTSettings(**settings_kwargs),
            sample_rate=audio_config.transport_in_sample_rate,
        )
    elif user_config.stt.provider == ServiceProviders.GLADIA.value:
        from pipecat.services.gladia.config import LanguageConfig

        language = getattr(user_config.stt, "language", None) or "en"
        settings_kwargs = {
            "model": user_config.stt.model,
            "language_config": LanguageConfig(
                languages=[language], code_switching=False
            ),
        }
        return GladiaSTTService(
            api_key=user_config.stt.api_key,
            settings=GladiaSTTSettings(**settings_kwargs),
            sample_rate=audio_config.transport_in_sample_rate,
        )
    elif user_config.stt.provider == ServiceProviders.SPEECHMATICS.value:
        from pipecat.services.speechmatics.stt import (
            AdditionalVocabEntry,
            OperatingPoint,
        )

        language = getattr(user_config.stt, "language", None) or "en"
        # Map model field to operating point (standard or enhanced)
        operating_point = (
            OperatingPoint.ENHANCED
            if user_config.stt.model == "enhanced"
            else OperatingPoint.STANDARD
        )
        # Convert keyterms to AdditionalVocabEntry objects for Speechmatics
        additional_vocab = []
        if keyterms:
            additional_vocab = [AdditionalVocabEntry(content=term) for term in keyterms]
        return SpeechmaticsSTTService(
            api_key=user_config.stt.api_key,
            settings=SpeechmaticsSTTSettings(
                language=language,
                operating_point=operating_point,
                additional_vocab=additional_vocab,
            ),
            sample_rate=audio_config.transport_in_sample_rate,
        )
    elif user_config.stt.provider == ServiceProviders.AZURE_SPEECH.value:
        from pipecat.transcriptions.language import Language as PipecatLanguage

        language_code = getattr(user_config.stt, "language", None) or "en-US"
        region = getattr(user_config.stt, "region", None) or "eastus"
        try:
            pipecat_language = PipecatLanguage(language_code)
        except ValueError:
            pipecat_language = language_code
        return AzureSTTService(
            api_key=user_config.stt.api_key,
            region=region,
            settings=AzureSTTSettings(language=pipecat_language),
            sample_rate=audio_config.transport_in_sample_rate,
        )
    elif user_config.stt.provider == ServiceProviders.SMALLEST.value:
        stt_model = user_config.stt.model
        language_code = getattr(user_config.stt, "language", None) or "en"
        if stt_model == "pulse-2":
            # pulse-2 is strictly English-only
            pipecat_language = Language.EN
        elif language_code in ("multi", "auto"):
            pipecat_language = "multi"
        else:
            try:
                pipecat_language = Language(language_code)
            except ValueError:
                pipecat_language = Language.EN

        settings_kwargs: dict[str, Any] = {
            "model": stt_model,
            "language": pipecat_language,
        }

        for bool_field in (
            "itn_normalize",
            "format",
            "redact_pii",
            "redact_pci",
            "endpointing",
        ):
            val = getattr(user_config.stt, bool_field, None)
            if val is not None and val != "":
                settings_kwargs[bool_field] = bool(val)

        raw_smallest_keywords = getattr(user_config.stt, "keywords", None)
        smallest_terms = []
        seen_smallest = set()
        if raw_smallest_keywords and str(raw_smallest_keywords).strip():
            for part in str(raw_smallest_keywords).split(","):
                clean = part.strip()
                if not clean:
                    continue
                base = clean.split(":")[0].strip().lower()
                if base not in seen_smallest:
                    seen_smallest.add(base)
                    # Smallest AI requires KEYWORD:INTENSIFIER; default to :1 if omitted
                    if ":" not in clean:
                        clean = f"{clean}:1"
                    smallest_terms.append(clean)

        if boost_affirmations:
            for aff in AFFIRMATION_KEYTERMS:
                if aff.lower() not in seen_smallest:
                    seen_smallest.add(aff.lower())
                    smallest_terms.append(f"{aff}:1")

        final_smallest_keywords = ",".join(smallest_terms[:100])
        if final_smallest_keywords:
            settings_kwargs["keywords"] = final_smallest_keywords

        eou_timeout = _extract_clean_setting(user_config.stt, "eou_timeout_ms", int)
        if eou_timeout is not None:
            settings_kwargs["eou_timeout_ms"] = eou_timeout

        return SmallestSTTService(
            api_key=user_config.stt.api_key,
            settings=SmallestSTTSettings(**settings_kwargs),
            sample_rate=audio_config.transport_in_sample_rate,
        )
    elif user_config.stt.provider == ServiceProviders.ELEVENLABS.value:
        language_code = getattr(user_config.stt, "language", None)
        pipecat_language = _resolve_elevenlabs_stt_language(language_code)

        _validate_runtime_service_url(user_config.stt.base_url, "base_url")
        elevenlabs_host = _elevenlabs_realtime_stt_host(user_config.stt.base_url)

        return ElevenLabsRealtimeSTTService(
            api_key=user_config.stt.api_key,
            base_url=elevenlabs_host,
            commit_strategy=CommitStrategy.VAD,
            settings=ElevenLabsRealtimeSTTSettings(
                model=user_config.stt.model,
                language=pipecat_language,
            ),
            should_interrupt=False,
            sample_rate=audio_config.transport_in_sample_rate,
        )
    else:
        raise HTTPException(
            status_code=400, detail=f"Invalid STT provider {user_config.stt.provider}"
        )


@_report_service_factory_failures(ErrorSource.TTS, config_section="tts")
def create_tts_service(
    user_config, audio_config: "AudioConfig", correlation_id: str | None = None
):
    """Create and return appropriate TTS service based on user configuration

    Args:
        user_config: User configuration containing TTS settings
        transport_type: Type of transport (e.g., 'twilio', 'webrtc')
    """
    logger.info(
        f"Creating TTS service: provider={user_config.tts.provider}, model={user_config.tts.model}"
    )
    # Create function call filter to prevent TTS from speaking function call tags
    xml_function_tag_filter = XMLFunctionTagFilter()
    if user_config.tts.provider == ServiceProviders.DEEPGRAM.value:
        voice = (getattr(user_config.tts, "voice", None) or "aura-2-helena-en").strip()
        speed = _extract_clean_setting(user_config.tts, "speed", float) or 1.0
        mip_opt_out = getattr(user_config.tts, "mip_opt_out", None)
        clean_mip = bool(mip_opt_out) if mip_opt_out is not None and mip_opt_out != "" else None
        tag = getattr(user_config.tts, "tag", None)
        clean_tag = [str(tag).strip()] if tag and str(tag).strip() else None

        if "flux" in voice.lower():
            from pipecat.services.deepgram.flux.tts import (
                DeepgramFluxTTSService,
                DeepgramFluxTTSSettings,
            )
            flux_settings = DeepgramFluxTTSSettings(voice=voice)
            if speed and speed != 1.0:
                flux_settings.speed = speed
            return DeepgramFluxTTSService(
                api_key=user_config.tts.api_key,
                sample_rate=audio_config.transport_out_sample_rate,
                mip_opt_out=clean_mip,
                tag=clean_tag,
                settings=flux_settings,
                text_filters=[xml_function_tag_filter],
                skip_aggregator_types=["recording_router", "recording"],
                silence_time_s=1.0,
            )

        deepgram_settings = DeepgramTTSSettings(voice=voice)
        if speed and speed != 1.0:
            deepgram_settings.speed = speed

        deepgram_kwargs: dict[str, Any] = {
            "api_key": user_config.tts.api_key,
            "sample_rate": audio_config.transport_out_sample_rate,
            "settings": deepgram_settings,
            "text_filters": [xml_function_tag_filter],
            "skip_aggregator_types": ["recording_router", "recording"],
            "silence_time_s": 1.0,
        }
        if clean_mip is not None:
            deepgram_kwargs["mip_opt_out"] = clean_mip

        return DeepgramTTSService(**deepgram_kwargs)
    elif user_config.tts.provider == ServiceProviders.OPENAI.value:
        kwargs = {}
        base_url = getattr(user_config.tts, "base_url", None)
        if base_url:
            _validate_runtime_service_url(base_url, "base_url")
            kwargs["base_url"] = base_url
        return OpenAITTSService(
            api_key=user_config.tts.api_key,
            sample_rate=OPENAI_SAMPLE_RATE,
            settings=OpenAITTSSettings(model=user_config.tts.model),
            text_filters=[xml_function_tag_filter],
            skip_aggregator_types=["recording_router", "recording"],
            silence_time_s=1.0,
            **kwargs,
        )
    elif user_config.tts.provider == ServiceProviders.GOOGLE.value:
        model = getattr(user_config.tts, "model", None) or "chirp_3_hd"
        language = getattr(user_config.tts, "language", None) or "en-US"
        voice = getattr(user_config.tts, "voice", None) or "en-US-Chirp3-HD-Charon"
        speed = getattr(user_config.tts, "speed", None)
        location = getattr(user_config.tts, "location", None) or None
        credentials = getattr(user_config.tts, "credentials", None)

        settings_kwargs = {
            "model": model,
            "voice": voice,
            "language": language,
        }
        if speed is not None and speed != 1.0:
            settings_kwargs["speaking_rate"] = speed

        return GoogleTTSService(
            credentials=credentials,
            location=location,
            settings=GoogleTTSSettings(**settings_kwargs),
            text_filters=[xml_function_tag_filter],
            skip_aggregator_types=["recording_router", "recording"],
            silence_time_s=1.0,
        )
    elif user_config.tts.provider == ServiceProviders.ELEVENLABS.value:
        # Backward compatible with older configuration "Name - voice_id"
        try:
            voice_id = user_config.tts.voice.split(" - ")[1]
        except IndexError:
            voice_id = user_config.tts.voice
        # ElevenLabs TTS consumes the full normalized WebSocket URL. Realtime
        # STT uses the same normalization before adapting it to Pipecat's
        # scheme-less base_url contract.
        _validate_runtime_service_url(user_config.tts.base_url, "base_url")
        elevenlabs_url = _elevenlabs_websocket_url(user_config.tts.base_url)
        return ElevenLabsTTSService(
            reconnect_on_error=False,
            api_key=user_config.tts.api_key,
            url=elevenlabs_url,
            settings=ElevenLabsTTSSettings(
                voice=voice_id,
                model=user_config.tts.model,
                stability=0.8,
                speed=user_config.tts.speed,
                similarity_boost=0.75,
            ),
            text_filters=[xml_function_tag_filter],
            skip_aggregator_types=["recording_router", "recording"],
            silence_time_s=1.0,
        )
    elif user_config.tts.provider == ServiceProviders.CARTESIA.value:
        speed = getattr(user_config.tts, "speed", None)
        volume = getattr(user_config.tts, "volume", None)
        gen_config_kwargs = {}
        if speed and speed != 1.0:
            gen_config_kwargs["speed"] = speed
        if volume and volume != 1.0:
            gen_config_kwargs["volume"] = volume
        generation_config = (
            GenerationConfig(**gen_config_kwargs) if gen_config_kwargs else None
        )
        language = getattr(user_config.tts, "language", None) or "en"
        return CartesiaTTSService(
            api_key=user_config.tts.api_key,
            settings=CartesiaTTSSettings(
                voice=user_config.tts.voice,
                model=user_config.tts.model,
                language=language,
                **(
                    {"generation_config": generation_config}
                    if generation_config
                    else {}
                ),
            ),
            text_filters=[xml_function_tag_filter],
            skip_aggregator_types=["recording_router", "recording"],
            silence_time_s=1.0,
        )
    elif user_config.tts.provider == ServiceProviders.INWORLD.value:
        voice = getattr(user_config.tts, "voice", None) or "Ashley"
        model = getattr(user_config.tts, "model", None) or "inworld-tts-2"
        speed = getattr(user_config.tts, "speed", None)
        language = getattr(user_config.tts, "language", None) or "en-US"
        delivery_mode = getattr(user_config.tts, "delivery_mode", None) or "BALANCED"
        return InworldTTSService(
            api_key=user_config.tts.api_key,
            settings=InworldTTSSettings(
                voice=voice,
                model=model,
                language=language,
                speaking_rate=speed,
                delivery_mode=delivery_mode,
            ),
            text_filters=[xml_function_tag_filter],
            skip_aggregator_types=["recording_router", "recording"],
            silence_time_s=1.0,
        )
    elif user_config.tts.provider == ServiceProviders.DOGRAH.value:
        # Convert HTTP URL to WebSocket URL for TTS
        base_url = MPS_API_URL.replace("http://", "ws://").replace("https://", "wss://")
        return DograhTTSService(
            base_url=base_url,
            api_key=user_config.tts.api_key,
            correlation_id=correlation_id,
            settings=DograhTTSSettings(
                model=user_config.tts.model,
                voice=user_config.tts.voice,
                speed=user_config.tts.speed,
            ),
            text_filters=[xml_function_tag_filter],
            skip_aggregator_types=["recording_router", "recording"],
            silence_time_s=1.0,
        )
    elif user_config.tts.provider == ServiceProviders.CAMB.value:
        from pipecat.services.camb.tts import CambTTSService

        voice_id = int(getattr(user_config.tts, "voice", None) or "147320")
        language = getattr(user_config.tts, "language", None) or "en-us"
        tts = CambTTSService(
            api_key=user_config.tts.api_key,
            voice_id=voice_id,
            model=user_config.tts.model,
            text_filters=[xml_function_tag_filter],
            skip_aggregator_types=["recording_router", "recording"],
        )
        # Set language directly as BCP-47 code (bypasses Language enum conversion)
        tts._settings.language = language
        return tts
    elif user_config.tts.provider == ServiceProviders.SPEACHES.value:
        _validate_runtime_service_url(user_config.tts.base_url, "base_url")
        return SpeachesTTSService(
            base_url=user_config.tts.base_url,
            api_key=user_config.tts.api_key or "none",
            settings=SpeachesTTSSettings(
                model=user_config.tts.model,
                voice=user_config.tts.voice,
                speed=user_config.tts.speed,
            ),
            text_filters=[xml_function_tag_filter],
            skip_aggregator_types=["recording_router", "recording"],
            silence_time_s=1.0,
        )
    elif user_config.tts.provider == ServiceProviders.RIME.value:
        speed = getattr(user_config.tts, "speed", None)
        language_code = getattr(user_config.tts, "language", None) or "en"
        rime_language_mapping = {
            "en": Language.EN,
            "de": Language.DE,
            "fr": Language.FR,
            "es": Language.ES,
            "hi": Language.HI,
        }
        pipecat_language = rime_language_mapping.get(language_code, Language.EN)
        settings_kwargs = {
            "voice": user_config.tts.voice,
            "model": user_config.tts.model,
            "language": pipecat_language,
        }
        if speed and speed != 1.0:
            settings_kwargs["speedAlpha"] = speed
        return RimeTTSService(
            api_key=user_config.tts.api_key,
            settings=RimeTTSSettings(**settings_kwargs),
            text_filters=[xml_function_tag_filter],
            skip_aggregator_types=["recording_router", "recording"],
            silence_time_s=1.0,
        )
    elif user_config.tts.provider == ServiceProviders.SARVAM.value:
        # Map Sarvam language code to pipecat Language enum for TTS
        language_mapping = {
            "bn-IN": Language.BN,
            "en-IN": Language.EN,
            "gu-IN": Language.GU,
            "hi-IN": Language.HI,
            "kn-IN": Language.KN,
            "ml-IN": Language.ML,
            "mr-IN": Language.MR,
            "od-IN": Language.OR,
            "pa-IN": Language.PA,
            "ta-IN": Language.TA,
            "te-IN": Language.TE,
        }
        language = getattr(user_config.tts, "language", None)
        pipecat_language = language_mapping.get(language, Language.HI)

        raw_voice = (getattr(user_config.tts, "voice", None) or "").strip().lower()
        tts_model = (getattr(user_config.tts, "model", "") or "bulbul:v2").strip()
        if not raw_voice:
            if "v4" in tts_model:
                voice = "shubh_enhi_ads"
            elif "v3" in tts_model:
                voice = "shubh"
            else:
                voice = "anushka"
        elif "v4" in tts_model:
            if raw_voice in SARVAM_V4_VOICES:
                voice = raw_voice
            elif raw_voice in SARVAM_V4_DEFAULT_VOICE_MAP:
                voice = SARVAM_V4_DEFAULT_VOICE_MAP[raw_voice]
            else:
                matched = next((v for v in SARVAM_V4_VOICES if v.startswith(f"{raw_voice}_")), None)
                voice = matched if matched else raw_voice
        elif "v3" in tts_model:
            if raw_voice in SARVAM_V3_VOICES:
                voice = raw_voice
            else:
                prefix = raw_voice.split("_")[0]
                voice = prefix if prefix in SARVAM_V3_VOICES else raw_voice
        else:
            voice = raw_voice
        speed = _extract_clean_setting(user_config.tts, "speed", float)
        settings_kwargs: dict[str, Any] = {
            "model": tts_model,
            "voice": voice,
            "language": pipecat_language,
        }
        if speed and speed != 1.0:
            settings_kwargs["pace"] = speed

        temp = _extract_clean_setting(user_config.tts, "temperature", float)
        if temp is not None and ("v3" in tts_model or "v4" in tts_model):
            settings_kwargs["temperature"] = temp

        min_buf = _extract_clean_setting(user_config.tts, "min_buffer_size", int)
        if min_buf is not None:
            settings_kwargs["min_buffer_size"] = min_buf

        max_chunk = _extract_clean_setting(user_config.tts, "max_chunk_length", int)
        if max_chunk is not None:
            settings_kwargs["max_chunk_length"] = max_chunk

        preproc = getattr(user_config.tts, "enable_preprocessing", None)
        if preproc is not None and preproc != "":
            settings_kwargs["enable_preprocessing"] = bool(preproc)

        pitch = _extract_clean_setting(user_config.tts, "pitch", float)
        if pitch is not None and "v2" in tts_model:
            settings_kwargs["pitch"] = pitch

        loudness = _extract_clean_setting(user_config.tts, "loudness", float)
        if loudness is not None and "v2" in tts_model:
            settings_kwargs["loudness"] = loudness

        return SarvamTTSService(
            api_key=user_config.tts.api_key,
            settings=SarvamTTSSettings(**settings_kwargs),
            text_filters=[xml_function_tag_filter],
            skip_aggregator_types=["recording_router", "recording"],
            silence_time_s=1.0,
        )
    elif user_config.tts.provider == ServiceProviders.MINIMAX.value:
        group_id = getattr(user_config.tts, "group_id", None)
        if not group_id:
            raise HTTPException(
                status_code=400,
                detail="MiniMax TTS requires a group_id. Configure it in your TTS settings.",
            )
        voice = getattr(user_config.tts, "voice", None) or "English_Graceful_Lady"
        speed = getattr(user_config.tts, "speed", None) or 1.0

        # Pipecat appends "?GroupId=..." to base_url as-is, so /t2a_v2 must
        # already be in the path.
        base_url = (
            getattr(user_config.tts, "base_url", None)
            or "https://api.minimax.io/v1/t2a_v2"
        ).rstrip("/")
        if not base_url.endswith("/t2a_v2"):
            base_url = f"{base_url}/t2a_v2"
        _validate_runtime_service_url(base_url, "base_url")

        session = aiohttp.ClientSession()
        return MiniMaxOwnedSessionTTSService(
            api_key=user_config.tts.api_key,
            group_id=group_id,
            base_url=base_url,
            aiohttp_session=session,
            settings=MiniMaxTTSSettings(
                model=user_config.tts.model,
                voice=voice,
                speed=speed,
            ),
            text_filters=[xml_function_tag_filter],
            skip_aggregator_types=["recording_router", "recording"],
            silence_time_s=1.0,
        )
    elif user_config.tts.provider == ServiceProviders.AZURE_SPEECH.value:
        region = getattr(user_config.tts, "region", None) or "eastus"
        voice = getattr(user_config.tts, "voice", None) or "en-US-AriaNeural"
        language = getattr(user_config.tts, "language", None) or "en-US"
        speed = getattr(user_config.tts, "speed", None) or 1.0
        # Map speed multiplier (0.5–2.0) to Azure SSML rate string (e.g. "1.25")
        rate = str(speed) if speed != 1.0 else None
        settings_kwargs: dict = {
            "voice": voice,
            "language": language,
        }
        if rate:
            settings_kwargs["rate"] = rate
        return AzureTTSService(
            api_key=user_config.tts.api_key,
            region=region,
            settings=AzureTTSSettings(**settings_kwargs),
            text_filters=[xml_function_tag_filter],
            skip_aggregator_types=["recording_router", "recording"],
            silence_time_s=1.0,
        )
    elif user_config.tts.provider == ServiceProviders.SMALLEST.value:
        language_code = getattr(user_config.tts, "language", None) or "en"
        if language_code.lower() == "auto":
            pipecat_language = "auto"
        else:
            try:
                pipecat_language = Language(language_code)
            except ValueError:
                pipecat_language = language_code

        speed = _extract_clean_setting(user_config.tts, "speed", float)
        model = user_config.tts.model.replace("lightning-v", "lightning_v")
        settings_kwargs = SmallestTTSSettings(
            model=model,
            voice=user_config.tts.voice,
            language=pipecat_language,
        )
        if speed and speed != 1.0:
            settings_kwargs.speed = speed

        custom_sample_rate = _extract_clean_setting(user_config.tts, "sample_rate", int)
        word_timestamps = getattr(user_config.tts, "word_timestamps", True)
        if word_timestamps is None or word_timestamps == "":
            word_timestamps = True

        service_kwargs: dict[str, Any] = {
            "api_key": user_config.tts.api_key,
            "settings": settings_kwargs,
            "word_timestamps": bool(word_timestamps),
            "text_filters": [xml_function_tag_filter],
            "skip_aggregator_types": ["recording_router", "recording"],
            "silence_time_s": 1.0,
        }
        if custom_sample_rate:
            service_kwargs["sample_rate"] = custom_sample_rate

        return SmallestTTSService(**service_kwargs)
    elif user_config.tts.provider == ServiceProviders.XAI.value:
        voice = getattr(user_config.tts, "voice", None) or "eve"
        language_code = getattr(user_config.tts, "language", None) or "en"
        if language_code.lower() == "auto":
            pipecat_language = "auto"
        else:
            try:
                pipecat_language = Language(language_code)
            except ValueError:
                pipecat_language = Language.EN
        return XAITTSService(
            api_key=user_config.tts.api_key,
            settings=XAIWebsocketTTSSettings(
                voice=voice,
                language=pipecat_language,
            ),
            text_filters=[xml_function_tag_filter],
            skip_aggregator_types=["recording_router", "recording"],
            silence_time_s=1.0,
        )
    elif user_config.tts.provider == ServiceProviders.LMNT.value:
        voice = getattr(user_config.tts, "voice", None) or "lily"
        model = getattr(user_config.tts, "model", None) or "aurora"
        language_code = getattr(user_config.tts, "language", None) or "en"
        try:
            pipecat_language = Language(language_code)
        except ValueError:
            pipecat_language = Language.EN
        return LmntTTSService(
            api_key=user_config.tts.api_key,
            sample_rate=audio_config.transport_out_sample_rate,
            # LMNT's streaming `format` field expects "raw" for signed 16-bit PCM
            # at the requested sample rate, which is what the output transport
            # consumes; "pcm_s16le" is not a valid LMNT format value.
            output_format="raw",
            settings=LmntTTSSettings(
                voice=voice,
                language=pipecat_language,
                model=model,
            ),
            text_filters=[xml_function_tag_filter],
            skip_aggregator_types=["recording_router", "recording"],
            silence_time_s=1.0,
        )
    else:
        raise HTTPException(
            status_code=400, detail=f"Invalid TTS provider {user_config.tts.provider}"
        )


def _migrate_deprecated_google_model(model: str) -> str:
    """Google removed the ``gemini-2.0-flash*`` models. Transparently upgrade
    any stored config that still references them to the 2.5 equivalent so old
    user configurations keep working instead of failing at runtime."""
    if model and model.startswith("gemini-2.0-flash"):
        migrated = model.replace("gemini-2.0-", "gemini-2.5-", 1)
        logger.warning(
            f"Google model '{model}' is no longer supported; using '{migrated}' instead"
        )
        return migrated
    return model


@_report_service_factory_failures(ErrorSource.LLM, provider_argument=0)
def create_llm_service_from_provider(
    provider: str,
    model: str,
    api_key: str | None,
    *,
    correlation_id: str | None = None,
    base_url: str | None = None,
    endpoint: str | None = None,
    aws_access_key: str | None = None,
    aws_secret_key: str | None = None,
    aws_region: str | None = None,
    project_id: str | None = None,
    location: str | None = None,
    credentials: str | None = None,
    temperature: float | None = None,
    bill_to: str | None = None,
    usage_context: str | None = None,
    reasoning_effort: str | None = None,
    max_tokens: int | None = None,
    max_completion_tokens: int | None = None,
    top_p: float | None = None,
    frequency_penalty: float | None = None,
    presence_penalty: float | None = None,
    seed: int | None = None,
    wiki_grounding: bool | None = None,
    **extra_kwargs,
):
    """Create an LLM service from explicit provider/model/api_key.

    Also used by create_llm_service which extracts these from user_config.

    Args:
        usage_context: Optional tag describing what the LLM instance is used for
            (e.g. "voicemail_detection"). Sent as request metadata by the Dograh
            provider; ignored by other providers.
    """
    default_temp = 0.0 if usage_context == "variable_extraction" else 0.1
    effective_temp = temperature if temperature is not None else default_temp

    logger.info(f"Creating LLM service: provider={provider}, model={model}")
    if provider in (
        ServiceProviders.OPENAI.value,
        ServiceProviders.ATLASCLOUD.value,
    ):
        service_kwargs = {}
        if base_url:
            _validate_runtime_service_url(base_url, "base_url")
            service_kwargs["base_url"] = base_url

        settings_dict: dict[str, Any] = {
            "model": model,
        }

        is_reasoning_model = any(prefix in model.lower() for prefix in ("gpt-5", "o1", "o3", "o4"))
        user_reasoning = reasoning_effort if reasoning_effort and reasoning_effort != "" else None

        if user_reasoning:
            settings_dict["extra"] = {"reasoning_effort": user_reasoning}
        elif "gpt-5" in model:
            # Preserves EXACT existing hardcoded behavior!
            settings_dict["extra"] = {"reasoning_effort": "minimal", "verbosity": "low"}
        elif not is_reasoning_model:
            # ONLY pass temperature to non-reasoning models (reasoning models return 400 Bad Request)
            settings_dict["temperature"] = effective_temp

        # Token handling: auto-map max_tokens to max_completion_tokens for reasoning models
        if max_completion_tokens is not None and max_completion_tokens != "":
            try:
                settings_dict["max_completion_tokens"] = int(max_completion_tokens)
            except (ValueError, TypeError):
                pass
        elif max_tokens is not None and max_tokens != "":
            try:
                tok_val = int(max_tokens)
                if is_reasoning_model:
                    settings_dict["max_completion_tokens"] = tok_val
                else:
                    settings_dict["max_tokens"] = tok_val
            except (ValueError, TypeError):
                pass

        if top_p is not None and top_p != "" and not is_reasoning_model:
            try:
                settings_dict["top_p"] = float(top_p)
            except (ValueError, TypeError):
                pass

        if frequency_penalty is not None and frequency_penalty != "" and not is_reasoning_model:
            try:
                settings_dict["frequency_penalty"] = float(frequency_penalty)
            except (ValueError, TypeError):
                pass

        if presence_penalty is not None and presence_penalty != "" and not is_reasoning_model:
            try:
                settings_dict["presence_penalty"] = float(presence_penalty)
            except (ValueError, TypeError):
                pass

        if seed is not None and seed != "":
            try:
                settings_dict["seed"] = int(seed)
            except (ValueError, TypeError):
                pass

        return OpenAILLMService(
            api_key=api_key,
            settings=OpenAILLMSettings(**settings_dict),
            **service_kwargs,
        )
    elif provider == ServiceProviders.GROQ.value:
        return GroqLLMService(
            api_key=api_key,
            settings=GroqLLMSettings(
                model=model,
                temperature=effective_temp,
            ),
        )
    elif provider == ServiceProviders.OPENROUTER.value:
        kwargs = {}
        if base_url:
            _validate_runtime_service_url(base_url, "base_url")
            kwargs["base_url"] = base_url
        return OpenRouterLLMService(
            api_key=api_key,
            settings=OpenRouterLLMSettings(
                model=model,
                temperature=effective_temp,
            ),
            **kwargs,
        )
    elif provider == ServiceProviders.GOOGLE.value:
        model = _migrate_deprecated_google_model(model)
        return DograhGoogleLLMService(
            api_key=api_key,
            settings=GoogleLLMSettings(
                model=model,
                temperature=effective_temp,
            ),
        )
    elif provider == ServiceProviders.GOOGLE_VERTEX.value:
        return DograhGoogleVertexLLMService(
            credentials=credentials,
            project_id=project_id,
            location=location or "us-east4",
            settings=GoogleVertexLLMSettings(
                model=model,
                temperature=effective_temp,
            ),
        )
    elif provider == ServiceProviders.AZURE.value:
        if endpoint:
            _validate_runtime_service_url(endpoint, "endpoint")
        return AzureLLMService(
            api_key=api_key,
            endpoint=endpoint,
            settings=AzureLLMSettings(
                model=model,
                temperature=effective_temp,
            ),
        )
    elif provider == ServiceProviders.DOGRAH.value:
        return DograhLLMService(
            base_url=f"{MPS_API_URL}/api/v1/llm",
            api_key=api_key,
            correlation_id=correlation_id,
            usage_context=usage_context,
            settings=OpenAILLMSettings(model=model),
        )
    elif provider == ServiceProviders.AWS_BEDROCK.value:
        return AWSBedrockLLMService(
            aws_access_key=aws_access_key,
            aws_secret_key=aws_secret_key,
            aws_region=aws_region,
            settings=AWSBedrockLLMSettings(model=model),
        )
    elif provider == ServiceProviders.SPEACHES.value:
        base_url = base_url or "http://localhost:11434/v1"
        _validate_runtime_service_url(base_url, "base_url")
        return SpeachesLLMService(
            base_url=base_url,
            api_key=api_key or "none",
            settings=SpeachesLLMSettings(model=model),
        )
    elif provider == ServiceProviders.HUGGINGFACE.value:
        base_url = base_url or "https://router.huggingface.co/v1"
        _validate_runtime_service_url(base_url, "base_url")
        return HuggingFaceLLMService(
            api_key=api_key,
            base_url=base_url,
            bill_to=bill_to,
            settings=HuggingFaceLLMSettings(model=model, temperature=0.1),
        )
    elif provider == ServiceProviders.MINIMAX.value:
        base_url = base_url or "https://api.minimax.io/v1"
        _validate_runtime_service_url(base_url, "base_url")
        return MiniMaxLLMService(
            api_key=api_key,
            base_url=base_url,
            settings=MiniMaxLLMService.Settings(
                model=model,
                temperature=temperature if temperature is not None else 1.0,
            ),
        )
    elif provider == ServiceProviders.SARVAM.value:
        settings_dict: dict[str, Any] = {
            "model": model,
            "temperature": temperature if temperature is not None else 0.5,
        }
        if reasoning_effort in ("none", "low", "medium", "high"):
            settings_dict["reasoning_effort"] = reasoning_effort

        if wiki_grounding is not None and wiki_grounding != "":
            settings_dict["wiki_grounding"] = bool(wiki_grounding)

        if max_tokens is not None and max_tokens != "":
            try:
                settings_dict["max_tokens"] = int(max_tokens)
            except (ValueError, TypeError):
                pass

        if top_p is not None and top_p != "":
            try:
                settings_dict["top_p"] = float(top_p)
            except (ValueError, TypeError):
                pass

        if frequency_penalty is not None and frequency_penalty != "":
            try:
                settings_dict["frequency_penalty"] = float(frequency_penalty)
            except (ValueError, TypeError):
                pass

        if presence_penalty is not None and presence_penalty != "":
            try:
                settings_dict["presence_penalty"] = float(presence_penalty)
            except (ValueError, TypeError):
                pass

        sarvam_base_url = base_url or "https://api.sarvam.ai/v1"
        return SarvamLLMService(
            api_key=api_key,
            base_url=sarvam_base_url,
            settings=SarvamLLMSettings(**settings_dict),
        )
    else:
        raise HTTPException(status_code=400, detail=f"Invalid LLM provider {provider}")


@_report_service_factory_failures(ErrorSource.LLM, config_section="realtime")
def create_realtime_llm_service(user_config, audio_config: "AudioConfig"):
    """Create a realtime (speech-to-speech) LLM service that handles STT+LLM+TTS.

    These services bypass separate STT/TTS and handle audio directly via
    a bidirectional WebSocket connection. Reads from user_config.realtime.
    """
    realtime_config = user_config.realtime
    provider = realtime_config.provider
    model = realtime_config.model
    api_key = realtime_config.api_key
    voice = getattr(realtime_config, "voice", None)
    language = getattr(realtime_config, "language", None)

    logger.info(
        f"Creating realtime LLM service: provider={provider}, model={model}, voice={voice}, language={language}"
    )

    if provider == ServiceProviders.OPENAI_REALTIME.value:
        from api.services.pipecat.realtime.openai_realtime import (
            DograhOpenAIRealtimeLLMService,
        )

        from pipecat.services.openai.realtime.events import (
            AudioConfiguration,
            AudioInput,
            AudioOutput,
            InputAudioTranscription,
            SessionProperties,
        )

        # Pin the transcription language when configured. Without it the model
        # auto-detects per utterance, which misfires on short/noisy telephony
        # audio (e.g. Portuguese transcribed as English or Chinese).
        transcription_kwargs = {}
        if language:
            transcription_kwargs["language"] = language

        return DograhOpenAIRealtimeLLMService(
            api_key=api_key,
            settings=DograhOpenAIRealtimeLLMService.Settings(
                model=model,
                session_properties=SessionProperties(
                    audio=AudioConfiguration(
                        input=AudioInput(
                            transcription=InputAudioTranscription(
                                **transcription_kwargs
                            ),
                        ),
                        output=AudioOutput(
                            voice=voice or "alloy",
                        ),
                    ),
                ),
            ),
        )
    elif provider == ServiceProviders.GROK_REALTIME.value:
        from api.services.pipecat.realtime.grok_realtime import (
            DograhGrokRealtimeLLMService,
        )

        from pipecat.services.xai.realtime.events import (
            AudioConfiguration,
            AudioInput,
            InputAudioTranscription,
            SessionProperties,
        )

        grok_voice = voice or "ara"
        if grok_voice.lower() in {"ara", "rex", "sal", "eve", "leo"}:
            grok_voice = grok_voice.lower()

        return DograhGrokRealtimeLLMService(
            api_key=api_key,
            settings=DograhGrokRealtimeLLMService.Settings(
                model=model,
                session_properties=SessionProperties(
                    voice=grok_voice,
                    audio=AudioConfiguration(
                        input=AudioInput(
                            transcription=InputAudioTranscription(),
                        ),
                    ),
                ),
            ),
        )
    elif provider == ServiceProviders.ULTRAVOX_REALTIME.value:
        from api.services.pipecat.realtime.ultravox_realtime import (
            DograhUltravoxOneShotInputParams,
            DograhUltravoxRealtimeLLMService,
        )

        return DograhUltravoxRealtimeLLMService(
            params=DograhUltravoxOneShotInputParams(
                api_key=api_key,
                model=model,
                voice=voice,
                output_medium="voice",
            ),
            settings=DograhUltravoxRealtimeLLMService.Settings(
                model=model,
                output_medium="voice",
            ),
        )
    elif provider == ServiceProviders.GOOGLE_REALTIME.value:
        from api.services.pipecat.realtime.gemini_live import (
            DograhGeminiLiveLLMService,
        )

        # Gemini Live enables input/output audio transcription by default
        # in its _connect() method — no need to configure it explicitly.
        settings_kwargs = {
            "model": model,
            "voice": voice or "Puck",
        }
        if language:
            settings_kwargs["language"] = language
        return DograhGeminiLiveLLMService(
            api_key=api_key,
            settings=DograhGeminiLiveLLMService.Settings(**settings_kwargs),
        )
    elif provider == ServiceProviders.GOOGLE_VERTEX_REALTIME.value:
        from api.services.pipecat.realtime.gemini_live_vertex import (
            DograhGeminiLiveVertexLLMService,
        )

        project_id = getattr(realtime_config, "project_id", None)
        location = getattr(realtime_config, "location", None) or "us-east4"
        credentials = getattr(realtime_config, "credentials", None)

        settings_kwargs = {
            "model": model,
            "voice": voice or "Charon",
        }
        if language:
            settings_kwargs["language"] = language
        return DograhGeminiLiveVertexLLMService(
            credentials=credentials,
            project_id=project_id,
            location=location,
            settings=DograhGeminiLiveVertexLLMService.Settings(**settings_kwargs),
        )
    elif provider == ServiceProviders.AZURE_REALTIME.value:
        from api.services.pipecat.realtime.azure_realtime import (
            DograhAzureRealtimeLLMService,
        )

        from pipecat.services.openai.realtime.events import (
            AudioConfiguration,
            AudioInput,
            AudioOutput,
            InputAudioTranscription,
            SessionProperties,
        )

        endpoint = getattr(realtime_config, "endpoint", None) or ""
        if not endpoint:
            raise HTTPException(
                status_code=400,
                detail="Azure Realtime requires an endpoint.",
            )
        _validate_runtime_service_url(endpoint, "endpoint")
        api_version = getattr(realtime_config, "api_version", None) or "v1"
        parsed_endpoint = urlparse(endpoint)
        if api_version == "v1":
            # Azure's GA Realtime API uses the deployment name as `model` and
            # deliberately has no date-based api-version query parameter.
            path = "/openai/v1/realtime"
            query = urlencode({"model": model})
        else:
            # Preserve explicitly configured preview deployments while users
            # migrate. Microsoft deprecated this protocol on April 30, 2026.
            path = "/openai/realtime"
            query = urlencode({"api-version": api_version, "deployment": model})
        wss_url = urlunparse(
            (
                "wss",
                parsed_endpoint.netloc,
                path,
                "",
                query,
                "",
            )
        )
        return DograhAzureRealtimeLLMService(
            api_key=api_key,
            base_url=wss_url,
            settings=DograhAzureRealtimeLLMService.Settings(
                model=model,
                session_properties=SessionProperties(
                    audio=AudioConfiguration(
                        input=AudioInput(
                            transcription=InputAudioTranscription(),
                        ),
                        output=AudioOutput(
                            voice=voice or "alloy",
                        ),
                    ),
                ),
            ),
        )
    else:
        raise HTTPException(
            status_code=400, detail=f"Invalid realtime LLM provider {provider}"
        )


def create_llm_service(
    user_config,
    correlation_id: str | None = None,
    usage_context: str | None = None,
):
    """Create and return appropriate LLM service based on user configuration."""
    llm_cfg = getattr(user_config, "llm", user_config)
    provider = llm_cfg.provider
    model = llm_cfg.model
    api_key = llm_cfg.api_key

    kwargs = {}
    if provider in (
        ServiceProviders.OPENAI.value,
        ServiceProviders.ATLASCLOUD.value,
    ) or provider == ServiceProviders.OPENROUTER.value:
        kwargs["base_url"] = getattr(llm_cfg, "base_url", None)
        kwargs["reasoning_effort"] = getattr(llm_cfg, "reasoning_effort", None)
        kwargs["max_completion_tokens"] = getattr(llm_cfg, "max_completion_tokens", None)
        kwargs["max_tokens"] = getattr(llm_cfg, "max_tokens", None)
        kwargs["top_p"] = getattr(llm_cfg, "top_p", None)
        kwargs["frequency_penalty"] = getattr(llm_cfg, "frequency_penalty", None)
        kwargs["presence_penalty"] = getattr(llm_cfg, "presence_penalty", None)
        kwargs["seed"] = getattr(llm_cfg, "seed", None)
    elif provider == ServiceProviders.AZURE.value:
        kwargs["endpoint"] = getattr(llm_cfg, "endpoint", None)
    elif provider == ServiceProviders.SPEACHES.value:
        kwargs["base_url"] = getattr(llm_cfg, "base_url", None)
    elif provider == ServiceProviders.HUGGINGFACE.value:
        kwargs["base_url"] = getattr(llm_cfg, "base_url", None)
        kwargs["bill_to"] = getattr(llm_cfg, "bill_to", None)
    elif provider == ServiceProviders.AWS_BEDROCK.value:
        kwargs["aws_access_key"] = getattr(llm_cfg, "aws_access_key", None)
        kwargs["aws_secret_key"] = getattr(llm_cfg, "aws_secret_key", None)
        kwargs["aws_region"] = getattr(llm_cfg, "aws_region", None)
    elif provider == ServiceProviders.GOOGLE_VERTEX.value:
        kwargs["project_id"] = getattr(llm_cfg, "project_id", None)
        kwargs["location"] = getattr(llm_cfg, "location", None)
        kwargs["credentials"] = getattr(llm_cfg, "credentials", None)
    elif provider == ServiceProviders.MINIMAX.value:
        kwargs["base_url"] = getattr(llm_cfg, "base_url", None)
        kwargs["temperature"] = getattr(llm_cfg, "temperature", None)
    elif provider == ServiceProviders.SARVAM.value:
        kwargs["base_url"] = getattr(llm_cfg, "base_url", None)
        kwargs["temperature"] = getattr(llm_cfg, "temperature", None)
        kwargs["reasoning_effort"] = getattr(llm_cfg, "reasoning_effort", None)
        kwargs["max_tokens"] = getattr(llm_cfg, "max_tokens", None)
        kwargs["top_p"] = getattr(llm_cfg, "top_p", None)
        kwargs["frequency_penalty"] = getattr(llm_cfg, "frequency_penalty", None)
        kwargs["presence_penalty"] = getattr(llm_cfg, "presence_penalty", None)
        kwargs["wiki_grounding"] = getattr(llm_cfg, "wiki_grounding", None)

    if hasattr(llm_cfg, "temperature") and llm_cfg.temperature is not None and "temperature" not in kwargs:
        kwargs["temperature"] = llm_cfg.temperature

    return create_llm_service_from_provider(
        provider,
        model,
        api_key,
        correlation_id=correlation_id,
        usage_context=usage_context,
        **kwargs,
    )


def create_llm_service_with_model_override(
    user_config: "EffectiveAIModelConfiguration",
    model_override: str | None,
    correlation_id: str | None = None,
    usage_context: str | None = None,
):
    """Create an LLM service with an optional model override.

    The copied configuration is delegated to ``create_llm_service`` so provider-
    specific settings continue to be extracted in one place.
    """
    if model_override is None:
        return create_llm_service(
            user_config,
            correlation_id=correlation_id,
            usage_context=usage_context,
        )

    if user_config.llm is None:
        raise ValueError("Cannot override the model without an LLM configuration")

    llm_config = user_config.llm.model_copy(update={"model": model_override})
    overridden_config = user_config.model_copy(update={"llm": llm_config})
    return create_llm_service(
        overridden_config,
        correlation_id=correlation_id,
        usage_context=usage_context,
    )
