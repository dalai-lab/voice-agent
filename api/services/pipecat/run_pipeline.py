import asyncio
import contextlib
import time

from api.db import db_client
from api.enums import WorkflowRunMode
from api.schemas.workflow_configurations import (
    DEFAULT_ALLOW_TRANSCRIPTION_FALLBACK,
    DEFAULT_EXTERNAL_TURN_USER_STOP_TIMEOUT,
    DEFAULT_MAX_CALL_DURATION_SECONDS,
    DEFAULT_MAX_USER_IDLE_TIMEOUT_SECONDS,
    DEFAULT_PROVISIONAL_VAD_PAUSE_SECS,
    DEFAULT_SMART_TURN_STOP_SECS,
    DEFAULT_TURN_SILENCE_TIMEOUT_SECS,
    DEFAULT_TURN_START_MIN_WORDS,
    DEFAULT_TURN_START_STRATEGY,
    DEFAULT_USER_TURN_STOP_TIMEOUT,
    MAX_USER_TURN_STOP_TIMEOUT,
    DEFAULT_VAD_CONFIDENCE,
    DEFAULT_VAD_MIN_VOLUME,
    DEFAULT_VAD_START_SECS,
    DEFAULT_VAD_STOP_SECS,
    DEFAULT_DYNAMIC_NOISE_FLOOR,
    DEFAULT_DYNAMIC_NOISE_FLOOR_MARGIN,
    DEFAULT_DYNAMIC_NOISE_FLOOR_MIN,
    DEFAULT_DYNAMIC_NOISE_FLOOR_MAX,
    DEFAULT_ENABLE_ASYMMETRIC_VAD,
    DEFAULT_ASYMMETRIC_VAD_SPEAKING_VOLUME_BOOST,
    DEFAULT_ASYMMETRIC_VAD_SPEAKING_START_SECS,
    DEFAULT_ASYMMETRIC_VAD_SPEAKING_CONFIDENCE_BOOST,
    DEFAULT_ENABLE_CARRIER_LOOPBACK_DETECTOR,
    DEFAULT_CARRIER_LOOPBACK_DRY_RUN,
)
from api.services.pipecat.carrier_loopback_detector import (
    CarrierLoopbackAnalyzer,
    CarrierLoopbackConfig,
    LoopbackInputGuard,
    LoopbackOutputTap,
)
from api.services.pipecat.dynamic_noise_floor import (
    DynamicNoiseFloorConfig,
    DynamicNoiseFloorTracker,
)
from api.services.call_concurrency import call_concurrency
from api.services.configuration.registry import ServiceProviders
from api.services.integrations import (
    IntegrationRuntimeContext,
    create_runtime_sessions,
)
from api.services.observability.active_calls import (
    register_active_call as register_worker_active_call,
)
from api.services.observability.active_calls import (
    unregister_active_call as unregister_worker_active_call,
)
from api.services.pipecat.audio_config import AudioConfig, create_audio_config
from api.services.pipecat.event_handlers import (
    register_audio_data_handler,
    register_event_handlers,
)
from api.services.pipecat.in_memory_buffers import InMemoryLogsBuffer
from api.services.pipecat.live_call_stream import LiveAudioPublisher, LiveCallPublisher
from api.services.pipecat.pipeline_builder import (
    build_pipeline,
    build_realtime_pipeline,
    create_pipeline_components,
    create_pipeline_task,
)
from api.services.pipecat.pipeline_engine_callbacks_processor import (
    PipelineEngineCallbacksProcessor,
)
from api.services.pipecat.pipeline_metrics_aggregator import PipelineMetricsAggregator
from api.services.pipecat.pre_call_fetch import execute_pre_call_fetch
from api.services.pipecat.realtime_feedback_events import (
    build_node_transition_event,
)
from api.services.pipecat.realtime_feedback_observer import (
    RealtimeFeedbackObserver,
    register_turn_log_handlers,
)
from api.services.pipecat.recording_audio_cache import (
    create_recording_audio_fetcher,
    warm_recording_cache,
)
from api.services.pipecat.recording_router_processor import RecordingRouterProcessor
from api.services.pipecat.service_factory import (
    create_llm_service,
    create_llm_service_from_provider,
    create_realtime_llm_service,
    create_stt_service,
    create_tts_service,
    stt_uses_external_turns,
)
from api.services.pipecat.tracing_config import (
    ensure_tracing,
)
from api.services.pipecat.transcript_log_coordinator import TranscriptLogCoordinator
from api.services.pipecat.transport_setup import create_webrtc_transport
from api.services.pipecat.worker_runner import run_pipeline_worker
from api.services.pipecat.ws_sender_registry import get_ws_sender
from api.services.pipecat.live_buffer_registry import register_live_buffer, unregister_live_buffer
from api.services.pipecat.live_event_bus import make_tapping_sender, close_run as close_live_event_bus
from api.services.telephony import registry as telephony_registry
from api.services.workflow.dto import ReactFlowDTO
from api.services.workflow.initial_context import merge_external_initial_context
from api.services.workflow.pipecat_engine import PipecatEngine
from api.services.workflow.workflow_graph import WorkflowGraph
from fastapi import HTTPException
from loguru import logger

from api.utils.template_renderer import render_template
from pipecat.audio.turn.smart_turn.base_smart_turn import SmartTurnParams
from pipecat.audio.turn.smart_turn.local_smart_turn_v3 import LocalSmartTurnAnalyzerV3
from pipecat.audio.vad.silero import SileroVADAnalyzer
from pipecat.audio.vad.vad_analyzer import VADParams
from pipecat.extensions.voicemail.voicemail_detector import VoicemailDetector
from pipecat.frames.frames import InterruptionFrame, TTSSpeakFrame
from pipecat.processors.aggregators.llm_response_universal import (
    LLMAssistantAggregatorParams,
    LLMContextAggregatorPair,
    LLMUserAggregatorParams,
)
from pipecat.transports.smallwebrtc.connection import SmallWebRTCConnection
from pipecat.turns.user_mute import (
    CallbackUserMuteStrategy,
    FunctionCallUserMuteStrategy,
    MuteUntilFirstBotCompleteUserMuteStrategy,
)
from pipecat.turns.user_start import (
    ExternalUserTurnStartStrategy,
    MinWordsUserTurnStartStrategy,
    ProvisionalVADUserTurnStartStrategy,
)
from pipecat.turns.user_start.transcription_user_turn_start_strategy import (
    TranscriptionUserTurnStartStrategy,
)
from pipecat.turns.user_start.vad_user_turn_start_strategy import (
    VADUserTurnStartStrategy,
)
from pipecat.turns.user_stop import (
    ExternalUserTurnStopStrategy,
    SpeechTimeoutUserTurnStopStrategy,
    TurnAnalyzerUserTurnStopStrategy,
)
from pipecat.turns.user_turn_strategies import UserTurnStrategies
from pipecat.utils.enums import EndTaskReason, RealtimeFeedbackType
from pipecat.utils.run_context import set_current_org_id, set_current_run_id

# Setup tracing if enabled
ensure_tracing()


DEFAULT_USER_TURN_STOP_TIMEOUT = DEFAULT_USER_TURN_STOP_TIMEOUT
EXTERNAL_TURN_USER_STOP_TIMEOUT = DEFAULT_EXTERNAL_TURN_USER_STOP_TIMEOUT


async def _warmup_llm_connection(llm) -> None:
    """Pre-warm the LLM provider's HTTP/TLS connection.

    Fires a minimal 1-token completion through the same internal httpx client
    that pipecat will use for real LLM calls. This ensures the TCP+TLS handshake
    with the provider API is done BEFORE the first user turn, eliminating the
    ~800ms cold-start penalty customers experience on the first bot response.

    Must be called as a fire-and-forget asyncio.create_task() immediately after
    the LLM service is created — while the pipeline setup and greeting TTS are
    still in progress.
    """
    # Only OpenAI-compatible services expose _client (OpenAI, Sarvam, Groq …).
    # Others are silently skipped.
    client = getattr(llm, "_client", None)
    if client is None:
        return

    model = None
    with contextlib.suppress(Exception):
        model = llm._settings.model  # type: ignore[attr-defined]

    if not model:
        return

    try:
        # GPT-5 models (gpt-5, gpt-5-mini, gpt-5-nano) require
        # `max_completion_tokens`; older models use the legacy `max_tokens`.
        token_limit_kwarg = (
            {"max_completion_tokens": 1}
            if isinstance(model, str) and "gpt-5" in model
            else {"max_tokens": 1}
        )
        await client.chat.completions.create(
            model=model,
            messages=[{"role": "user", "content": "1"}],
            **token_limit_kwarg,
            stream=False,
        )
    except Exception as e:
        logger.warning(f"LLM connection warmup failed for model {model}: {e}")


def _resolve_vad_params(run_configs: dict) -> VADParams:
    vad_start_secs = run_configs.get("vad_start_secs")
    return VADParams(
        min_volume=float(run_configs.get("vad_min_volume", DEFAULT_VAD_MIN_VOLUME)),
        confidence=float(run_configs.get("vad_confidence", DEFAULT_VAD_CONFIDENCE)),
        start_secs=float(
            vad_start_secs if vad_start_secs is not None else DEFAULT_VAD_START_SECS
        ),
        stop_secs=float(run_configs.get("vad_stop_secs", DEFAULT_VAD_STOP_SECS)),
    )


def _resolve_dynamic_noise_floor_tracker(run_configs: dict) -> DynamicNoiseFloorTracker:
    vad_params = _resolve_vad_params(run_configs)
    config = DynamicNoiseFloorConfig(
        enabled=bool(run_configs.get("dynamic_noise_floor", DEFAULT_DYNAMIC_NOISE_FLOOR)),
        static_threshold=vad_params.min_volume,
        static_confidence=vad_params.confidence,
        normal_start_secs=vad_params.start_secs,
        margin=float(run_configs.get("dynamic_noise_floor_margin", DEFAULT_DYNAMIC_NOISE_FLOOR_MARGIN)),
        min_bound=float(run_configs.get("dynamic_noise_floor_min", DEFAULT_DYNAMIC_NOISE_FLOOR_MIN)),
        max_bound=float(run_configs.get("dynamic_noise_floor_max", DEFAULT_DYNAMIC_NOISE_FLOOR_MAX)),
        asymmetric_enabled=bool(run_configs.get("enable_asymmetric_vad", DEFAULT_ENABLE_ASYMMETRIC_VAD)),
        speaking_volume_boost=float(
            run_configs.get(
                "asymmetric_speaking_volume_boost",
                DEFAULT_ASYMMETRIC_VAD_SPEAKING_VOLUME_BOOST,
            )
        ),
        speaking_start_secs=float(
            run_configs.get(
                "asymmetric_speaking_start_secs",
                DEFAULT_ASYMMETRIC_VAD_SPEAKING_START_SECS,
            )
        ),
        speaking_confidence_boost=float(
            run_configs.get(
                "asymmetric_speaking_confidence_boost",
                DEFAULT_ASYMMETRIC_VAD_SPEAKING_CONFIDENCE_BOOST,
            )
        ),
    )
    tracker = DynamicNoiseFloorTracker(config)
    if config.enabled:
        logger.info(
            f"[Pipeline] Dynamic Noise Floor tracker ACTIVE (static={config.static_threshold:.2f}, "
            f"margin={config.margin:.2f}, bounds=[{config.min_bound:.2f}, {config.max_bound:.2f}])"
        )
    if config.asymmetric_enabled:
        logger.info(
            f"[Pipeline] Smart Asymmetric VAD ACTIVE (vol_boost=+{config.speaking_volume_boost:.2f}, "
            f"start_secs={config.speaking_start_secs:.2f}s, conf_boost=+{config.speaking_confidence_boost:.2f})"
        )
    return tracker


def _resolve_user_turn_stop_timeout(
    run_configs: dict, *, uses_external_turns: bool
) -> float:
    if "user_turn_stop_timeout" in run_configs:
        return float(run_configs["user_turn_stop_timeout"])
    if uses_external_turns:
        return float(
            run_configs.get(
                "external_turn_user_stop_timeout",
                DEFAULT_EXTERNAL_TURN_USER_STOP_TIMEOUT,
            )
        )
    return float(
        run_configs.get("user_turn_stop_timeout", DEFAULT_USER_TURN_STOP_TIMEOUT)
    )


def _resolve_turn_start_min_words(run_configs: dict) -> int:
    return max(
        1,
        int(run_configs.get("turn_start_min_words", DEFAULT_TURN_START_MIN_WORDS)),
    )


def _resolve_provisional_vad_pause_secs(run_configs: dict) -> float:
    return max(
        0.1,
        float(
            run_configs.get(
                "provisional_vad_pause_secs", DEFAULT_PROVISIONAL_VAD_PAUSE_SECS
            )
        ),
    )


def _create_non_realtime_user_turn_start_strategies(
    run_configs: dict, *, uses_external_turns: bool
):
    """Return user turn start strategies for non-realtime pipelines."""

    turn_start_strategy = run_configs.get(
        "turn_start_strategy", DEFAULT_TURN_START_STRATEGY
    )
    allow_transcription_fallback = bool(
        run_configs.get(
            "allow_transcription_fallback", DEFAULT_ALLOW_TRANSCRIPTION_FALLBACK
        )
    )

    if turn_start_strategy == "min_words":
        require_vad_for_interruption = bool(
            run_configs.get("enable_asymmetric_vad", DEFAULT_ENABLE_ASYMMETRIC_VAD)
        )
        return [
            MinWordsUserTurnStartStrategy(
                min_words=_resolve_turn_start_min_words(run_configs),
                allow_transcription_fallback=allow_transcription_fallback,
                require_vad_for_interruption=require_vad_for_interruption,
            )
        ]

    if turn_start_strategy == "provisional_vad":
        return [
            ProvisionalVADUserTurnStartStrategy(
                pause_secs=_resolve_provisional_vad_pause_secs(run_configs),
                allow_transcription_fallback=allow_transcription_fallback,
            ),
        ]

    if uses_external_turns:
        # The STT emits its own turn boundaries and owns interruptions. Local
        # VAD is deliberately kept out of the default start strategies: it would
        # win the race on raw voice activity and start the turn before the STT
        # confirms a real turn.
        return [ExternalUserTurnStartStrategy(enable_interruptions=True)]

    if allow_transcription_fallback:
        return [TranscriptionUserTurnStartStrategy(), VADUserTurnStartStrategy()]

    return [VADUserTurnStartStrategy()]


def _create_non_realtime_user_turn_stop_strategies(
    run_configs: dict, *, uses_external_turns: bool, stack_tier: str | None = None
):
    """Return user turn stop strategies for non-realtime pipelines."""

    if uses_external_turns:
        return [ExternalUserTurnStopStrategy()]

    silence_secs = float(
        run_configs.get(
            "turn_silence_timeout_secs", DEFAULT_TURN_SILENCE_TIMEOUT_SECS
        )
    )
    if stack_tier == "standard":
        silence_secs = max(silence_secs, 1.2)

    if run_configs.get("turn_stop_strategy") == "turn_analyzer":
        smart_turn_params = SmartTurnParams(
            stop_secs=run_configs.get(
                "smart_turn_stop_secs", DEFAULT_SMART_TURN_STOP_SECS
            )
        )
        fallback_timeout = max(silence_secs + 0.6, float(smart_turn_params.stop_secs) + 0.5)
        logger.debug(
            f"[DEBUG-TRACE: TURN-STRATEGY] Enabled TurnAnalyzerUserTurnStopStrategy (stop_secs={smart_turn_params.stop_secs}s, user_speech_timeout={silence_secs}s, fallback_timeout={fallback_timeout}s)"
        )
        return [
            TurnAnalyzerUserTurnStopStrategy(
                turn_analyzer=LocalSmartTurnAnalyzerV3(params=smart_turn_params),
                user_speech_timeout=silence_secs,
            ),
            # Safety fallback: prevents orphaned turns if ML model stalls on single words
            SpeechTimeoutUserTurnStopStrategy(user_speech_timeout=fallback_timeout),
        ]

    logger.debug(
        f"[DEBUG-TRACE: TURN-STRATEGY] Enabled standard SpeechTimeoutUserTurnStopStrategy (silence_timeout={silence_secs}s)"
    )
    return [SpeechTimeoutUserTurnStopStrategy(user_speech_timeout=silence_secs)]


def _create_realtime_user_turn_config(
    provider: str,
    run_configs: dict | None = None,
    dynamic_tracker: DynamicNoiseFloorTracker | None = None,
):
    """Return user turn strategies and optional local VAD for realtime providers."""

    def external_provider_turn_config():
        return (
            UserTurnStrategies(
                start=[ExternalUserTurnStartStrategy()],
                stop=[ExternalUserTurnStopStrategy(wait_for_transcript=False)],
            ),
            None,
        )

    def local_vad_turn_config(*, enable_interruptions: bool):
        tracker = dynamic_tracker or _resolve_dynamic_noise_floor_tracker(run_configs or {})
        return (
            UserTurnStrategies(
                start=[
                    VADUserTurnStartStrategy(enable_interruptions=enable_interruptions)
                ],
                stop=[SpeechTimeoutUserTurnStopStrategy(wait_for_transcript=False)],
            ),
            SileroVADAnalyzer(
                params=_resolve_vad_params(run_configs or {}),
                dynamic_tracker=tracker,
            ),
        )

    if provider in {
        ServiceProviders.GOOGLE_REALTIME.value,
        ServiceProviders.GOOGLE_VERTEX_REALTIME.value,
    }:
        # Let Gemini Live own barge-in via its server-side VAD, but keep local
        # Silero VAD for early user-turn start and speaking-state tracking.
        return local_vad_turn_config(enable_interruptions=False)

    if provider in {
        ServiceProviders.OPENAI_REALTIME.value,
        ServiceProviders.AZURE_REALTIME.value,
    }:
        # OpenAI-compatible Realtime services already emit speaking-state frames
        # and interruption events from the provider, so the aggregator should
        # follow those external signals rather than run its own local VAD.
        return external_provider_turn_config()
    if provider == ServiceProviders.GROK_REALTIME.value:
        # Grok Voice Agent emits server-side speech-start/stop and
        # interruption signals, so local VAD should stay out of the way.
        return external_provider_turn_config()
    if provider == ServiceProviders.ULTRAVOX_REALTIME.value:
        # Ultravox does not emit user-turn frames, so local VAD supplies
        # lifecycle signals for Dograh observers/controllers.
        return local_vad_turn_config(enable_interruptions=True)

    return local_vad_turn_config(enable_interruptions=True)


async def run_pipeline_telephony(
    websocket,
    *,
    provider_name: str,
    workflow_id: int,
    workflow_run_id: int,
    organization_id: int,
    call_id: str,
    transport_kwargs: dict,
) -> None:
    """Run a pipeline for any telephony provider."""
    # Register before any async setup so deploy drains see calls that are still
    # resolving DB/config/transport state.
    register_worker_active_call(workflow_run_id)
    try:
        async with call_concurrency.hold_slot_heartbeat(workflow_run_id):
            await _run_pipeline_telephony_impl(
                websocket,
                provider_name=provider_name,
                workflow_id=workflow_id,
                workflow_run_id=workflow_run_id,
                organization_id=organization_id,
                call_id=call_id,
                transport_kwargs=transport_kwargs,
            )
    finally:
        try:
            await call_concurrency.unregister_active_call(workflow_run_id)
        finally:
            unregister_worker_active_call(workflow_run_id)


async def _run_pipeline_telephony_impl(
    websocket,
    *,
    provider_name: str,
    workflow_id: int,
    workflow_run_id: int,
    organization_id: int,
    call_id: str,
    transport_kwargs: dict,
) -> None:
    """Run a pipeline for any telephony provider.

    Replaces the previous per-provider run_pipeline_<x> functions. The
    provider's transport factory and audio config are looked up from the
    registry, so adding a new provider requires no changes here.

    Args:
        websocket: The accepted WebSocket from the provider.
        provider_name: Stable identifier of the provider (registry key).
        workflow_id: Workflow being executed.
        workflow_run_id: Workflow run row.
        organization_id: Tenant owning the workflow and the run. Every lookup
            below is scoped by it; the workflow owner is read off the workflow
            row and used only for attribution.
        call_id: Provider call identifier.
        transport_kwargs: Provider-specific kwargs forwarded to the transport
            factory (e.g. stream_sid + call_sid for Twilio).
    """
    logger.debug(f"Running {provider_name} pipeline for workflow_run {workflow_run_id}")
    set_current_run_id(workflow_run_id)

    workflow = await db_client.get_workflow(
        workflow_id, organization_id=organization_id
    )
    if not workflow:
        raise HTTPException(status_code=404, detail="Workflow not found")
    set_current_org_id(workflow.organization_id)

    ambient_noise_config = None
    if workflow.workflow_configurations:
        ambient_noise_config = workflow.workflow_configurations.get(
            "ambient_noise_configuration"
        )

    # The telephony config id is stamped on the workflow run when it's created
    # (test call, campaign dispatch, inbound). Transports use it to load creds
    # from the right config row. Falls back to None for legacy runs (transports
    # then resolve the org's default config).
    workflow_run = await db_client.get_workflow_run(
        workflow_run_id, organization_id=organization_id
    )
    if not workflow_run:
        raise HTTPException(status_code=404, detail="Workflow run not found")
    if workflow_run.workflow_id != workflow_id:
        raise HTTPException(status_code=400, detail="workflow_run_workflow_mismatch")

    telephony_configuration_id = None
    if workflow_run.initial_context:
        telephony_configuration_id = workflow_run.initial_context.get(
            "telephony_configuration_id"
        )

    # Resolve effective org config here so the transport can tune its
    # bot-stopped-speaking fallback based on is_realtime; pass the resolved
    # values into _run_pipeline so it doesn't fetch them again.
    from api.services.configuration.ai_model_configuration import (
        get_effective_ai_model_configuration_for_workflow,
        get_effective_stack_tier_for_workflow,
    )

    run_configs = workflow_run.definition.workflow_configurations or {}
    noise_cancellation_config = run_configs.get("noise_cancellation_configuration") or (
        (workflow.workflow_configurations or {}).get("noise_cancellation_configuration")
    )
    user_config = await get_effective_ai_model_configuration_for_workflow(
        organization_id=workflow.organization_id,
        workflow_configurations=run_configs,
    )
    stack_tier = await get_effective_stack_tier_for_workflow(
        organization_id=workflow.organization_id,
        workflow_configurations=run_configs,
    )
    if stack_tier == "standard":
        ambient_noise_config = None
    is_realtime = bool(user_config.is_realtime and user_config.realtime is not None)

    spec = telephony_registry.get(provider_name)
    audio_config = create_audio_config(provider_name)

    transport = await spec.transport_factory(
        websocket,
        workflow_run_id,
        audio_config,
        workflow.organization_id,
        ambient_noise_config=ambient_noise_config,
        noise_cancellation_config=noise_cancellation_config,
        telephony_configuration_id=telephony_configuration_id,
        is_realtime=is_realtime,
        **transport_kwargs,
    )

    try:
        await _run_pipeline_impl(
            transport,
            workflow_id,
            workflow_run_id,
            # Attribution only — scoping is driven by organization_id below.
            workflow.user_id,
            call_context_vars={"call_id": call_id},
            audio_config=audio_config,

            workflow_run=workflow_run,
            resolved_user_config=user_config,
            organization_id=organization_id,
        )
    except Exception as e:
        logger.error(
            f"[run {workflow_run_id}] Error in {provider_name} pipeline: {e}",
            exc_info=True,
        )
        raise


async def run_pipeline_smallwebrtc(
    webrtc_connection: SmallWebRTCConnection,
    workflow_id: int,
    workflow_run_id: int,
    user_id: int,
    call_context_vars: dict = {},
    user_provider_id: str | None = None,
    organization_id: int | None = None,
    dtmf_queue: asyncio.Queue | None = None,
) -> None:
    """Run pipeline for WebRTC connections."""
    # Register before any async setup so deploy drains see calls that are still
    # resolving DB/config/transport state.
    register_worker_active_call(workflow_run_id)
    try:
        async with call_concurrency.hold_slot_heartbeat(workflow_run_id):
            await _run_pipeline_smallwebrtc_impl(
                webrtc_connection,
                workflow_id,
                workflow_run_id,
                user_id,
                call_context_vars=call_context_vars,
                user_provider_id=user_provider_id,
                organization_id=organization_id,
                dtmf_queue=dtmf_queue,
            )
    finally:
        try:
            await call_concurrency.unregister_active_call(workflow_run_id)
        finally:
            unregister_worker_active_call(workflow_run_id)


async def _run_pipeline_smallwebrtc_impl(
    webrtc_connection: SmallWebRTCConnection,
    workflow_id: int,
    workflow_run_id: int,
    user_id: int,
    call_context_vars: dict = {},
    user_provider_id: str | None = None,
    organization_id: int | None = None,
    dtmf_queue: asyncio.Queue | None = None,
) -> None:
    """Run pipeline for WebRTC connections"""
    logger.debug(
        f"Running pipeline for WebRTC connection with workflow_id: {workflow_id} and workflow_run_id: {workflow_run_id}"
    )
    set_current_run_id(workflow_run_id)

    workflow_scope = (
        {"organization_id": organization_id}
        if organization_id is not None
        else {"user_id": user_id}
    )

    # Get workflow to extract all pipeline configurations.
    workflow = await db_client.get_workflow(workflow_id, **workflow_scope)

    # Set org context early so tasks created by the transport inherit it
    if workflow:
        set_current_org_id(workflow.organization_id)

    ambient_noise_config = None
    if workflow and workflow.workflow_configurations:
        if "ambient_noise_configuration" in workflow.workflow_configurations:
            ambient_noise_config = workflow.workflow_configurations[
                "ambient_noise_configuration"
            ]

    # Create audio configuration for WebRTC
    audio_config = create_audio_config(WorkflowRunMode.SMALLWEBRTC.value)

    # Resolve workflow_run + effective org config here so the transport can
    # tune its bot-stopped-speaking fallback based on is_realtime. _run_pipeline
    # reuses these via kwargs so we don't fetch twice.
    from api.services.configuration.ai_model_configuration import (
        get_effective_ai_model_configuration_for_workflow,
        get_effective_stack_tier_for_workflow,
    )

    workflow_run = await db_client.get_workflow_run(workflow_run_id, **workflow_scope)
    if not workflow_run:
        raise HTTPException(status_code=404, detail="Workflow run not found")
    if workflow_run.workflow_id != workflow_id:
        raise HTTPException(
            status_code=400,
            detail="workflow_run_workflow_mismatch",
        )

    run_configs = (
        (workflow_run.definition.workflow_configurations or {}) if workflow_run else {}
    )
    noise_cancellation_config = run_configs.get("noise_cancellation_configuration") or (
        (workflow.workflow_configurations or {}).get("noise_cancellation_configuration")
        if workflow
        else None
    )
    user_config = await get_effective_ai_model_configuration_for_workflow(
        organization_id=workflow.organization_id if workflow else None,
        workflow_configurations=run_configs,
    )
    stack_tier = await get_effective_stack_tier_for_workflow(
        organization_id=workflow.organization_id if workflow else None,
        workflow_configurations=run_configs,
    )
    if stack_tier == "standard":
        ambient_noise_config = None
    is_realtime = bool(user_config.is_realtime and user_config.realtime is not None)

    transport = await create_webrtc_transport(
        webrtc_connection,
        workflow_run_id,
        audio_config,
        ambient_noise_config,
        is_realtime=is_realtime,
        noise_cancellation_config=noise_cancellation_config,
    )
    await _run_pipeline_impl(
        transport,
        workflow_id,
        workflow_run_id,
        user_id,
        call_context_vars=call_context_vars,
        audio_config=audio_config,
        user_provider_id=user_provider_id,
        workflow_run=workflow_run,
        resolved_user_config=user_config,
        organization_id=organization_id,
        dtmf_queue=dtmf_queue,
    )


async def _run_pipeline(
    transport,
    workflow_id: int,
    workflow_run_id: int,
    user_id: int,
    call_context_vars: dict = {},
    audio_config: AudioConfig = None,
    user_provider_id: str | None = None,
    workflow_run=None,
    resolved_user_config=None,
    organization_id: int | None = None,
) -> None:
    """Run the pipeline with active-call drain accounting."""
    register_worker_active_call(workflow_run_id)
    try:
        async with call_concurrency.hold_slot_heartbeat(workflow_run_id):
            await _run_pipeline_impl(
                transport,
                workflow_id,
                workflow_run_id,
                user_id,
                call_context_vars=call_context_vars,
                audio_config=audio_config,
                user_provider_id=user_provider_id,
                workflow_run=workflow_run,
                resolved_user_config=resolved_user_config,
                organization_id=organization_id,
            )
    finally:
        try:
            await call_concurrency.unregister_active_call(workflow_run_id)
        finally:
            unregister_worker_active_call(workflow_run_id)


async def _run_pipeline_impl(
    transport,
    workflow_id: int,
    workflow_run_id: int,
    user_id: int,
    call_context_vars: dict = {},
    audio_config: AudioConfig = None,
    user_provider_id: str | None = None,
    workflow_run=None,
    resolved_user_config=None,
    organization_id: int | None = None,
    dtmf_queue: asyncio.Queue | None = None,
) -> None:
    """
    Run the pipeline with the given transport and configuration

    Args:
        transport: The transport to use for the pipeline
        workflow_id: The ID of the workflow
        workflow_run_id: The ID of the workflow run
        user_id: The ID of the user
        workflow_run: Pre-fetched workflow run row. Fetched here if None.
        resolved_user_config: Organization model configuration with workflow
            model_overrides already applied. Fetched and resolved here if None.
    """
    workflow_scope = (
        {"organization_id": organization_id}
        if organization_id is not None
        else {"user_id": user_id}
    )

    if workflow_run is None:
        workflow_run = await db_client.get_workflow_run(
            workflow_run_id, **workflow_scope
        )
    if not workflow_run:
        raise HTTPException(status_code=404, detail="Workflow run not found")
    if workflow_run.workflow_id != workflow_id:
        raise HTTPException(
            status_code=400,
            detail="workflow_run_workflow_mismatch",
        )

    # If the workflow run is already completed, we don't need to run it again
    if workflow_run.is_completed:
        raise HTTPException(status_code=400, detail="Workflow run already completed")

    merged_call_context_vars = dict(workflow_run.initial_context or {})
    # If there is some extra call_context_vars, fold them in. Persistence
    # happens once below, after runtime_configuration is also resolved.
    if call_context_vars:
        merged_call_context_vars = merge_external_initial_context(
            merged_call_context_vars, call_context_vars
        )

    # Get workflow for metadata (name, organization_id, call_disposition_codes)
    workflow = await db_client.get_workflow(workflow_id, **workflow_scope)
    if not workflow:
        raise HTTPException(status_code=404, detail="Workflow not found")

    # Use the run's pinned definition for graph + configs (not the workflow's current)
    run_definition = workflow_run.definition
    run_workflow_json = run_definition.workflow_json
    run_configs = run_definition.workflow_configurations or {}

    # Extract configurations from the version's workflow_configurations
    max_call_duration_seconds = DEFAULT_MAX_CALL_DURATION_SECONDS
    max_user_idle_timeout = DEFAULT_MAX_USER_IDLE_TIMEOUT_SECONDS
    keyterms = None  # Dictionary words for STT boosting
    transcript_config = run_configs.get("transcript_configuration") or {}
    include_transcript_end_timestamps = bool(
        transcript_config.get("include_end_timestamps", False)
    )

    if run_configs:
        if "max_call_duration" in run_configs:
            max_call_duration_seconds = run_configs["max_call_duration"]
            
    # Enforce org-level Talkar WORKFLOW_TIMEOUT_SECONDS over workflow config
    from api.enums import OrganizationConfigurationKey
    org_timeout_cfg = await db_client.get_configuration(
        workflow.organization_id, OrganizationConfigurationKey.WORKFLOW_TIMEOUT_SECONDS.value
    )
    if not org_timeout_cfg:
        group_cfg = await db_client.get_configuration(
            workflow.organization_id, OrganizationConfigurationKey.CONCURRENCY_GROUP_ID.value
        )
        if group_cfg and group_cfg.value:
            master_org_id = (
                group_cfg.value.get("value")
                if isinstance(group_cfg.value, dict)
                else group_cfg.value
            )
            if master_org_id:
                try:
                    org_timeout_cfg = await db_client.get_configuration(
                        int(master_org_id),
                        OrganizationConfigurationKey.WORKFLOW_TIMEOUT_SECONDS.value,
                    )
                except (ValueError, TypeError):
                    pass

    if org_timeout_cfg and org_timeout_cfg.value is not None:
        try:
            if isinstance(org_timeout_cfg.value, dict):
                timeout_val = org_timeout_cfg.value.get("value", max_call_duration_seconds)
            else:
                timeout_val = org_timeout_cfg.value
            org_timeout_seconds = int(timeout_val)
            if org_timeout_seconds > 0:
                max_call_duration_seconds = (
                    min(max_call_duration_seconds, org_timeout_seconds)
                    if max_call_duration_seconds > 0
                    else org_timeout_seconds
                )
        except (ValueError, TypeError, AttributeError):
            pass

    if run_configs:
        if "max_user_idle_timeout" in run_configs:
            max_user_idle_timeout = run_configs["max_user_idle_timeout"]

        if "dictionary" in run_configs:
            dictionary = run_configs["dictionary"]
            if dictionary and isinstance(dictionary, str):
                keyterms = [
                    term.strip() for term in dictionary.split(",") if term.strip()
                ]

    # Resolve model overrides from the version onto global org config (skip
    # when the caller already resolved it).
    from api.services.configuration.ai_model_configuration import (
        get_effective_ai_model_configuration_for_workflow,
        get_effective_stack_tier_for_workflow,
    )

    if resolved_user_config is None:
        user_config = await get_effective_ai_model_configuration_for_workflow(
            organization_id=workflow.organization_id,
            workflow_configurations=run_configs,
        )
    else:
        user_config = resolved_user_config

    stack_tier = await get_effective_stack_tier_for_workflow(
        organization_id=workflow.organization_id,
        workflow_configurations=run_configs,
    )

    workflow_graph = WorkflowGraph(
        ReactFlowDTO.model_validate(run_workflow_json),
        skip_instance_constraints_for={"trigger"},
    )
    uses_variable_extraction = workflow_graph.uses_variable_extraction()

    from api.services.managed_model_services import (
        MPS_CORRELATION_ID_CONTEXT_KEY,
        ensure_mps_correlation_id,
    )

    mps_correlation_id = await ensure_mps_correlation_id(
        ai_model_config=user_config,
        workflow_run_id=workflow_run_id,
        initial_context=merged_call_context_vars,
    )
    if mps_correlation_id:
        merged_call_context_vars[MPS_CORRELATION_ID_CONTEXT_KEY] = mps_correlation_id

    # Detect realtime mode (speech-to-speech services like OpenAI Realtime, Gemini Live)
    is_realtime = user_config.is_realtime and user_config.realtime is not None

    _llm_warmup_task = None

    # Create services based on user configuration
    if is_realtime:
        llm = create_realtime_llm_service(user_config, audio_config)
        stt = None
        tts = None
        # Realtime services don't implement run_inference, so create a
        # separate text LLM for variable extraction and other out-of-band
        # inference calls.
        inference_llm = create_llm_service(
            user_config,
            correlation_id=mps_correlation_id,
        )
    else:
        turn_start_strategy = run_configs.get(
            "turn_start_strategy", DEFAULT_TURN_START_STRATEGY
        )
        turn_start_min_words = int(
            run_configs.get("turn_start_min_words", DEFAULT_TURN_START_MIN_WORDS)
        )
        stt = create_stt_service(
            user_config,
            audio_config,
            keyterms=keyterms,
            correlation_id=mps_correlation_id,
            boost_affirmations=bool(run_configs.get("boost_affirmations", True)),
            mid_speech_flush_interval_secs=(
                0.55 if turn_start_strategy == "min_words" else 0.0
            ),
            mid_speech_flush_min_words=turn_start_min_words,
        )
        tts = create_tts_service(
            user_config,
            audio_config,
            correlation_id=mps_correlation_id,
        )
        llm = create_llm_service(user_config, correlation_id=mps_correlation_id)
        inference_llm = None

    # ------------------------------------------------------------------
    # Variable Extraction LLM Resolution
    # ------------------------------------------------------------------
    variable_extraction_llm = None
    if getattr(user_config, "extraction_llm", None):
        try:
            # Enforce deterministic extraction temperature (0.0)
            extraction_cfg = user_config.extraction_llm.model_copy(deep=True)
            if hasattr(extraction_cfg, "temperature"):
                extraction_cfg.temperature = 0.0

            variable_extraction_llm = create_llm_service(
                extraction_cfg,
                correlation_id=mps_correlation_id,
                usage_context="variable_extraction",
            )
            if hasattr(variable_extraction_llm, "_settings") and hasattr(
                variable_extraction_llm._settings, "temperature"
            ):
                variable_extraction_llm._settings.temperature = 0.0

            logger.info(
                f"Configured dedicated variable extraction LLM: "
                f"provider={extraction_cfg.provider}, model={extraction_cfg.model}"
            )
        except Exception as e:
            logger.warning(
                f"Failed to create dedicated extraction LLM "
                f"({user_config.extraction_llm.provider}/{user_config.extraction_llm.model}): {e}. "
                f"Falling back to primary conversation LLM."
            )
            variable_extraction_llm = None

    if variable_extraction_llm is None:
        variable_extraction_llm = (
            create_llm_service(
                user_config,
                correlation_id=mps_correlation_id,
                usage_context="variable_extraction",
            )
            if uses_variable_extraction
            and user_config.llm.provider == ServiceProviders.DOGRAH.value
            else inference_llm or llm
        )

    # ------------------------------------------------------------------
    # Concurrent Connection Pre-warming
    # ------------------------------------------------------------------
    if run_configs.get("llm_connection_warmup_enabled", True):
        # Warm up the voice LLM
        if not is_realtime and llm is not None:
            _llm_warmup_task = asyncio.create_task(_warmup_llm_connection(llm))
            _llm_warmup_task.add_done_callback(lambda t: t)

        # If extraction uses a separate client, warm it up concurrently
        if variable_extraction_llm is not None and variable_extraction_llm is not llm:
            _ext_warmup_task = asyncio.create_task(
                _warmup_llm_connection(variable_extraction_llm)
            )
            _ext_warmup_task.add_done_callback(lambda t: t)

    # ------------------------------------------------------------------
    # Stamping Runtime Configuration for Analytics & CDR
    # ------------------------------------------------------------------
    if is_realtime:
        # llm_* refers to the side-channel text LLM (variable extraction,
        # voicemail detection); realtime_* is the speech-to-speech service.
        runtime_configuration = {
            "realtime_provider": user_config.realtime.provider,
            "realtime_model": user_config.realtime.model,
            "llm_provider": user_config.llm.provider,
            "llm_model": user_config.llm.model,
        }
    else:
        runtime_configuration = {
            "stt_provider": user_config.stt.provider,
            "stt_model": user_config.stt.model,
            "tts_provider": user_config.tts.provider,
            "tts_model": user_config.tts.model,
            "llm_provider": user_config.llm.provider,
            "llm_model": user_config.llm.model,
            "extraction_llm_provider": (
                user_config.extraction_llm.provider
                if getattr(user_config, "extraction_llm", None)
                else user_config.llm.provider
            ),
            "extraction_llm_model": (
                user_config.extraction_llm.model
                if getattr(user_config, "extraction_llm", None)
                else user_config.llm.model
            ),
        }
    merged_call_context_vars = {
        **merged_call_context_vars,
        "runtime_configuration": runtime_configuration,
    }
    await db_client.update_workflow_run(
        workflow_run_id, initial_context=merged_call_context_vars
    )

    # Pre-call fetch: fire early so it runs concurrently with remaining setup
    pre_call_fetch_task = None
    start_node = workflow_graph.nodes.get(workflow_graph.start_node_id)
    if (
        start_node
        and start_node.pre_call_fetch_enabled
        and start_node.pre_call_fetch_url
    ):
        logger.info(
            f"Pre-call fetch enabled for workflow run {workflow_run_id}, "
            f"firing request to {start_node.pre_call_fetch_url}"
        )
        pre_call_fetch_task = asyncio.create_task(
            execute_pre_call_fetch(
                url=start_node.pre_call_fetch_url,
                credential_uuid=start_node.pre_call_fetch_credential_uuid,
                call_context_vars=merged_call_context_vars,
                workflow_id=workflow_id,
                organization_id=workflow.organization_id,
            )
        )

    # Create in-memory logs buffer early so it can be used by engine callbacks
    in_memory_logs_buffer = InMemoryLogsBuffer(workflow_run_id)
    # DEMO-ONLY: expose buffer for read-only live transcript endpoint (no call impact)
    register_live_buffer(workflow_run_id, in_memory_logs_buffer)

    # Create node transition callback (always logs to buffer, optionally streams to WS)
    ws_sender = get_ws_sender(workflow_run_id)
    # DEMO-ONLY: wrap ws_sender to also fan-out events to SSE subscribers (no call impact)
    ws_sender = make_tapping_sender(workflow_run_id, ws_sender)

    async def send_node_transition(
        node_id: str,
        node_name: str,
        previous_node_id: str | None,
        previous_node_name: str | None,
        allow_interrupt: bool = False,
    ) -> None:
        """Send node transition event to logs buffer and optionally via WebSocket."""
        # Update current node on the buffer so subsequent events are tagged
        in_memory_logs_buffer.set_current_node(node_id, node_name)

        message = build_node_transition_event(
            node_id=node_id,
            node_name=node_name,
            previous_node_id=previous_node_id,
            previous_node_name=previous_node_name,
            allow_interrupt=allow_interrupt,
        )
        # Send via WebSocket if available
        if ws_sender:
            try:
                await ws_sender({**message, "node_id": node_id, "node_name": node_name})
            except Exception as e:
                logger.debug(f"Failed to send node transition via WebSocket: {e}")

        # Always log to in-memory buffer (node_id/node_name injected by buffer's append)
        try:
            await in_memory_logs_buffer.append(message)
        except Exception as e:
            logger.error(f"Failed to append node transition to logs buffer: {e}")

    node_transition_callback = send_node_transition

    # Extract embeddings configuration from user config
    embeddings_api_key = None
    embeddings_model = None
    embeddings_base_url = None
    embeddings_provider = None
    embeddings_endpoint = None
    embeddings_api_version = None
    if user_config and user_config.embeddings:
        from api.services.configuration.ai_model_configuration import (
            apply_managed_embeddings_base_url,
        )

        embeddings_api_key = user_config.embeddings.api_key
        embeddings_model = user_config.embeddings.model
        embeddings_provider = getattr(user_config.embeddings, "provider", None)
        embeddings_base_url = apply_managed_embeddings_base_url(
            provider=embeddings_provider,
            base_url=getattr(user_config.embeddings, "base_url", None),
        )
        embeddings_endpoint = getattr(user_config.embeddings, "endpoint", None)
        embeddings_api_version = getattr(user_config.embeddings, "api_version", None)

    # Check if the workflow has any active recordings so the engine can
    # include recording response mode instructions in all node prompts.
    has_recordings = await db_client.has_active_recordings(workflow.organization_id)

    context_compaction_enabled = (workflow.workflow_configurations or {}).get(
        "context_compaction_enabled", False
    )
    # Context compaction doesn't apply in realtime mode: the speech-to-speech
    # service manages its own conversation state server-side.
    if is_realtime and context_compaction_enabled:
        logger.info("Disabling context_compaction_enabled for realtime workflow run")
        context_compaction_enabled = False

    cross_node_variable_injection_enabled = (workflow.workflow_configurations or {}).get(
        "cross_node_variable_injection_enabled", False
    )

    engine = PipecatEngine(
        llm=llm,
        inference_llm=inference_llm,
        variable_extraction_llm=variable_extraction_llm,
        workflow=workflow_graph,
        call_context_vars=merged_call_context_vars,
        workflow_run_id=workflow_run_id,
        node_transition_callback=node_transition_callback,
        embeddings_api_key=embeddings_api_key,
        embeddings_model=embeddings_model,
        embeddings_base_url=embeddings_base_url,
        embeddings_provider=embeddings_provider,
        embeddings_endpoint=embeddings_endpoint,
        embeddings_api_version=embeddings_api_version,
        has_recordings=has_recordings,
        context_compaction_enabled=context_compaction_enabled,
        enable_dtmf=getattr(workflow, "enable_dtmf", False),
        cross_node_variable_injection_enabled=cross_node_variable_injection_enabled,
    )

    # Create pipeline components
    audio_buffer, context = create_pipeline_components(audio_config)

    integration_runtime_sessions = create_runtime_sessions(
        IntegrationRuntimeContext(
            workflow_run_id=workflow_run_id,
            workflow_run=workflow_run,
            workflow_graph=workflow_graph,
            run_definition=run_definition,
            user_config=user_config,
            is_realtime=is_realtime,
            context_messages_provider=lambda: context.messages,
        )
    )

    # Set the context, audio_config, and audio_buffer after creation
    engine.set_context(context)
    engine.set_audio_config(audio_config)

    assistant_params = LLMAssistantAggregatorParams(
        correct_aggregation_callback=engine.create_aggregation_correction_callback(),
    )

    user_mute_strategies = [
        MuteUntilFirstBotCompleteUserMuteStrategy(),
        FunctionCallUserMuteStrategy(),
        CallbackUserMuteStrategy(should_mute_callback=engine.should_mute_user),
    ]
    dynamic_noise_tracker = _resolve_dynamic_noise_floor_tracker(run_configs)
    user_vad_analyzer = SileroVADAnalyzer(
        params=_resolve_vad_params(run_configs),
        dynamic_tracker=dynamic_noise_tracker,
    )

    # Configure turn strategies based on STT provider, model, and workflow configuration
    if is_realtime:
        uses_external_turns = False
        # Realtime services still need user-turn tracking even when the model
        # itself owns speech generation and interruption behavior.
        user_turn_strategies, user_vad_analyzer = _create_realtime_user_turn_config(
            user_config.realtime.provider,
            run_configs=run_configs,
            dynamic_tracker=dynamic_noise_tracker,
        )
    else:
        # Some STT services emit their own turn boundaries, so the aggregator
        # follows those external signals. Other models use configurable turn
        # detection.
        uses_external_turns = stt_uses_external_turns(user_config)
        user_turn_start_strategies = _create_non_realtime_user_turn_start_strategies(
            run_configs,
            uses_external_turns=uses_external_turns,
        )
        turn_start_strategy = run_configs.get(
            "turn_start_strategy", DEFAULT_TURN_START_STRATEGY
        )
        logger.info(
            f"[run {workflow_run_id}] Non-realtime interrupt strategy "
            f"requested={turn_start_strategy} "
            f"uses_external_turns={uses_external_turns}"
        )

        user_turn_stop_strategies = _create_non_realtime_user_turn_stop_strategies(
            run_configs,
            uses_external_turns=uses_external_turns,
            stack_tier=stack_tier,
        )
        user_turn_strategies = UserTurnStrategies(
            start=user_turn_start_strategies,
            stop=user_turn_stop_strategies,
        )

    user_turn_stop_timeout = _resolve_user_turn_stop_timeout(
        run_configs,
        uses_external_turns=uses_external_turns,
    )

    allow_transcription_fallback = bool(
        run_configs.get(
            "allow_transcription_fallback", DEFAULT_ALLOW_TRANSCRIPTION_FALLBACK
        )
    )

    user_params = LLMUserAggregatorParams(
        user_turn_strategies=user_turn_strategies,
        user_mute_strategies=user_mute_strategies,
        user_turn_stop_timeout=user_turn_stop_timeout,
        user_idle_timeout=max_user_idle_timeout,
        vad_analyzer=user_vad_analyzer,
        allow_transcription_fallback=allow_transcription_fallback,
    )
    context_aggregator = LLMContextAggregatorPair(
        context,
        assistant_params=assistant_params,
        user_params=user_params,
        realtime_service_mode=is_realtime,
    )

    _raw_turn_silence = run_configs.get("turn_silence_timeout_secs")
    _base_silence_secs = (
        0.6
        if is_realtime
        else max(
            float(
                _raw_turn_silence
                if _raw_turn_silence is not None
                else DEFAULT_TURN_SILENCE_TIMEOUT_SECS
            ),
            1.2 if stack_tier == "standard" else 0.0,
        )
    )
    _raw_smart_turn_stop = run_configs.get("smart_turn_stop_secs")
    _smart_turn_stop_secs = float(
        _raw_smart_turn_stop
        if _raw_smart_turn_stop is not None
        else DEFAULT_SMART_TURN_STOP_SECS
    )

    def _apply_node_silence_timeout(target_silence_secs: float) -> None:
        user_controller = context_aggregator.user().user_turn_controller
        stop_strategies = user_controller.user_turn_strategies.stop or []
        has_turn_analyzer = any(
            isinstance(s, TurnAnalyzerUserTurnStopStrategy) for s in stop_strategies
        )
        for s in stop_strategies:
            if isinstance(s, TurnAnalyzerUserTurnStopStrategy):
                s.user_speech_timeout = target_silence_secs
            elif isinstance(s, SpeechTimeoutUserTurnStopStrategy):
                if has_turn_analyzer:
                    s.user_speech_timeout = max(
                        target_silence_secs + 0.6, _smart_turn_stop_secs + 0.5
                    )
                else:
                    s.user_speech_timeout = target_silence_secs
        if not uses_external_turns and not is_realtime:
            user_controller.user_turn_stop_timeout = min(
                MAX_USER_TURN_STOP_TIMEOUT,
                max(user_turn_stop_timeout, target_silence_secs + 0.8),
            )

    engine.set_silence_timeout_callback(
        _apply_node_silence_timeout,
        base_turn_silence_timeout_secs=_base_silence_secs,
        stack_tier=stack_tier,
    )

    async def _logged_llm_text_frame_callback(text: str):
        logger.debug(
            f"[DEBUG-TRACE: PIPELINE] LLMTextFrame passing downstream to TTS ({len(text)} chars): '{text[:60]}...'"
        )
        await engine.handle_llm_text_frame(text)

    # Create usage metrics aggregator with engine's callback
    async def _wrapped_dtmf_callback(digit: str):
        if dynamic_noise_tracker:
            dynamic_noise_tracker.set_dtmf_active(True)
        try:
            await engine.handle_dtmf_event(digit)
        finally:
            if dynamic_noise_tracker:
                dynamic_noise_tracker.set_dtmf_active(False)

    pipeline_engine_callback_processor = PipelineEngineCallbacksProcessor(
        max_call_duration_seconds=max_call_duration_seconds,
        max_duration_end_task_callback=engine.create_max_duration_callback(),
        generation_started_callback=engine.create_generation_started_callback(),
        llm_text_frame_callback=_logged_llm_text_frame_callback,
        dtmf_callback=_wrapped_dtmf_callback,
    )

    pipeline_metrics_aggregator = PipelineMetricsAggregator()
    engine.set_pipeline_metrics_aggregator(pipeline_metrics_aggregator)

    user_context_aggregator = context_aggregator.user()
    assistant_context_aggregator = context_aggregator.assistant()

    # Store the user aggregator on the engine so tools (e.g. wait_for_user)
    # can subscribe to transcript events even while user frames are muted.
    engine.set_user_aggregator(user_context_aggregator)

    # Register user idle event handlers
    user_idle_handler = engine.create_user_idle_handler()

    @user_context_aggregator.event_handler("on_user_turn_idle")
    async def on_user_turn_idle(aggregator):
        logger.debug("[DEBUG-TRACE: TURN] User idle detected")
        await user_idle_handler.handle_idle(aggregator)

    @user_context_aggregator.event_handler("on_user_turn_started")
    async def on_user_turn_started(aggregator, strategy):
        strat_name = strategy.__class__.__name__ if strategy else "unknown"
        logger.debug(f"[DEBUG-TRACE: TURN] User turn STARTED (strategy={strat_name})")
        user_idle_handler.reset()
        await engine.handle_user_turn_started_on_end_call()

    @user_context_aggregator.event_handler("on_user_turn_stopped")
    async def on_user_turn_stopped(aggregator, strategy, *args):
        strat_name = strategy.__class__.__name__ if strategy else "unknown"
        logger.debug(f"[DEBUG-TRACE: TURN] User turn STOPPED (strategy={strat_name}) -> passing context to LLM")

    voicemail_detector = None
    voicemail_mailbox_task: asyncio.Task | None = None
    recording_router = None

    # Create recording audio fetcher (used by recording router, audio greetings,
    # and audio transition speech)
    fetch_audio = create_recording_audio_fetcher(
        organization_id=workflow.organization_id,
        pipeline_sample_rate=audio_config.pipeline_sample_rate,
    )
    engine.set_fetch_recording_audio(fetch_audio)

    voicemail_config = (workflow.workflow_configurations or {}).get(
        "voicemail_detection", {}
    )
    is_outbound_telephony = (
        workflow_run.mode != WorkflowRunMode.SMALLWEBRTC.value
        and merged_call_context_vars.get("direction") != "inbound"
    )
    raw_vm_message = (voicemail_config.get("voicemail_message") or "").strip()
    mailbox_message_mode = bool(raw_vm_message) and is_outbound_telephony
    vm_max_wait_secs = float(
        voicemail_config.get("voicemail_message_max_wait_secs", 12.0)
    )

    if is_realtime and voicemail_config.get("enabled", False):
        logger.info(
            f"Disabling voicemail detection for realtime workflow run {workflow_run_id}"
        )
    if voicemail_config.get("enabled", False) and not is_realtime:
        logger.info(f"Voicemail detection enabled for workflow run {workflow_run_id}")
        # Create a separate LLM instance for the voicemail sub-pipeline
        # (can't share with main pipeline as it would mess up frame linking)
        if voicemail_config.get("use_workflow_llm", True):
            voicemail_llm = create_llm_service(
                user_config,
                correlation_id=mps_correlation_id,
                usage_context="voicemail_detection",
            )
        else:
            voicemail_llm = create_llm_service_from_provider(
                provider=voicemail_config.get("provider", "openai"),
                model=voicemail_config.get("model", "gpt-4.1"),
                api_key=voicemail_config.get("api_key", ""),
                usage_context="voicemail_detection",
            )

        long_speech_timeout = voicemail_config.get("long_speech_timeout", 8.0)
        custom_system_prompt = voicemail_config.get("system_prompt") or None

        voicemail_detector = VoicemailDetector(
            llm=voicemail_llm,
            long_speech_timeout=long_speech_timeout,
            custom_system_prompt=custom_system_prompt,
            mailbox_message_mode=mailbox_message_mode,
        )

        # Register event handler to end task when voicemail is detected (standard mode)
        @voicemail_detector.event_handler("on_voicemail_detected")
        async def _on_voicemail_detected(_processor):
            logger.info(f"Voicemail detected for workflow run {workflow_run_id}")
            await engine.end_call_with_reason(
                reason=EndTaskReason.VOICEMAIL_DETECTED.value,
                abort_immediately=True,
            )

        @voicemail_detector.event_handler("on_voicemail_carrier_detected")
        async def _on_voicemail_carrier_detected(_processor):
            logger.info(
                f"Carrier voicemail detected for workflow run {workflow_run_id}; hanging up immediately"
            )
            user_idle_handler.disarm()
            engine._gathered_context["voicemail_type"] = "carrier"
            engine._gathered_context["voicemail_message_left"] = False
            await engine.end_call_with_reason(
                reason=EndTaskReason.VOICEMAIL_DETECTED.value,
                abort_immediately=True,
            )

        @voicemail_detector.event_handler("on_voicemail_mailbox_detected")
        async def _on_voicemail_mailbox_detected(_processor):
            nonlocal voicemail_mailbox_task
            if engine._call_disposed or (
                voicemail_mailbox_task and not voicemail_mailbox_task.done()
            ):
                return

            logger.info(
                f"Personal mailbox detected for workflow run {workflow_run_id}; "
                f"waiting up to {vm_max_wait_secs}s for beep/silence before leaving message"
            )
            # Suppress StartCall greeting / idle timers while waiting for mailbox beep
            engine._mute_pipeline = True
            user_idle_handler.disarm()
            if engine.task:
                await engine.task.queue_frames([InterruptionFrame()])

            async def _leave_voicemail_message():
                try:
                    settled = await voicemail_detector.wait_for_mailbox_silence(
                        tail_secs=1.0,
                        max_wait_secs=vm_max_wait_secs,
                    )
                    if engine._call_disposed:
                        return
                    if not settled:
                        logger.info(
                            f"Mailbox greeting did not settle within {vm_max_wait_secs}s "
                            f"for workflow run {workflow_run_id}; hanging up"
                        )
                        engine._gathered_context["voicemail_type"] = "mailbox"
                        engine._gathered_context["voicemail_message_left"] = False
                        await engine.end_call_with_reason(
                            reason=EndTaskReason.VOICEMAIL_DETECTED.value,
                            abort_immediately=True,
                        )
                        return

                    rendered_message = raw_vm_message
                    try:
                        rendered = render_template(
                            raw_vm_message,
                            engine._build_render_context(),
                        )
                        if isinstance(rendered, str):
                            rendered_message = rendered.strip()
                    except Exception as exc:
                        logger.warning(
                            f"Failed to render voicemail_message template for run {workflow_run_id}: {exc}"
                        )

                    engine._gathered_context["voicemail_type"] = "mailbox"
                    if not rendered_message:
                        engine._gathered_context["voicemail_message_left"] = False
                        await engine.end_call_with_reason(
                            reason=EndTaskReason.VOICEMAIL_DETECTED.value,
                            abort_immediately=True,
                        )
                        return

                    engine._mute_pipeline = False
                    engine._gathered_context["voicemail_message_left"] = True
                    spoken = await engine.speak_and_wait_for_completion(rendered_message)
                    if not spoken:
                        logger.warning(
                            f"Timed out waiting for voicemail message TTS completion for run {workflow_run_id}"
                        )
                    if not engine._call_disposed:
                        await engine.end_call_with_reason(
                            reason=EndTaskReason.VOICEMAIL_DETECTED.value,
                            abort_immediately=False,
                        )
                except asyncio.CancelledError:
                    logger.debug(
                        f"Mailbox voicemail wait cancelled for workflow run {workflow_run_id}"
                    )

            voicemail_mailbox_task = asyncio.create_task(_leave_voicemail_message())

    # Recording router is only meaningful in non-realtime mode (it routes between
    # pre-recorded audio playback and dynamic TTS; realtime LLMs produce audio
    # directly).
    if not is_realtime and has_recordings:
        recording_router = RecordingRouterProcessor(
            audio_sample_rate=audio_config.pipeline_sample_rate,
            fetch_recording_audio=fetch_audio,
        )
        # Warm the recording cache in the background so audio is ready
        # before the first playback request.
        asyncio.create_task(
            warm_recording_cache(
                organization_id=workflow.organization_id,
                pipeline_sample_rate=audio_config.pipeline_sample_rate,
            )
        )

    # Create Carrier RTP Loopback Detector for telephony calls (disabled on SmallWebRTC)
    loopback_input_guard = None
    loopback_output_tap = None
    is_telephony_mode = workflow_run.mode != WorkflowRunMode.SMALLWEBRTC.value
    loopback_enabled = bool(
        run_configs.get(
            "enable_carrier_loopback_detector",
            DEFAULT_ENABLE_CARRIER_LOOPBACK_DETECTOR,
        )
    )
    if is_telephony_mode and loopback_enabled:
        loopback_dry_run = bool(
            run_configs.get("carrier_loopback_dry_run", DEFAULT_CARRIER_LOOPBACK_DRY_RUN)
        )
        loopback_analyzer = CarrierLoopbackAnalyzer(
            CarrierLoopbackConfig(enabled=True, dry_run=loopback_dry_run)
        )

        async def _on_loopback_detected(corr: float, lag_ms: float):
            logger.error(
                f"[run {workflow_run_id}] Carrier loopback detected "
                f"(corr={corr:.4f}, lag={lag_ms:.1f}ms) — aborting call leg"
            )
            await engine.end_call_with_reason(
                reason=EndTaskReason.CARRIER_LOOPBACK.value,
                abort_immediately=True,
            )

        loopback_input_guard = LoopbackInputGuard(
            analyzer=loopback_analyzer,
            on_loopback_detected=_on_loopback_detected,
            workflow_run_id=workflow_run_id,
        )
        loopback_output_tap = LoopbackOutputTap(analyzer=loopback_analyzer)

    # Build the pipeline
    if is_realtime:
        pipeline = build_realtime_pipeline(
            transport,
            llm,
            audio_buffer,
            user_context_aggregator,
            assistant_context_aggregator,
            pipeline_engine_callback_processor,
            pipeline_metrics_aggregator,
            voicemail_detector=voicemail_detector,
            loopback_input_guard=loopback_input_guard,
            loopback_output_tap=loopback_output_tap,
        )
    else:
        pipeline = build_pipeline(
            transport,
            stt,
            audio_buffer,
            llm,
            tts,
            user_context_aggregator,
            assistant_context_aggregator,
            pipeline_engine_callback_processor,
            pipeline_metrics_aggregator,
            voicemail_detector=voicemail_detector,
            recording_router=recording_router,
            loopback_input_guard=loopback_input_guard,
            loopback_output_tap=loopback_output_tap,
        )

    # Create pipeline task with audio configuration
    task = create_pipeline_task(pipeline, workflow_run_id, audio_config)

    def _get_audio_offset_ms() -> int | None:
        return audio_buffer.recorded_audio_ms()

    _vad_params = getattr(user_vad_analyzer, "params", None)
    transcript_log_coordinator = TranscriptLogCoordinator(
        in_memory_logs_buffer,
        audio_offset_fn=_get_audio_offset_ms,
        user_vad_lookback_ms=(
            (
                lambda: max(
                    0,
                    int(
                        _vad_params.start_secs * 1000
                        if getattr(_vad_params, "start_secs", None) is not None
                        else TranscriptLogCoordinator.USER_VAD_LOOKBACK_MS
                    ),
                )
            )
            if _vad_params is not None
            else TranscriptLogCoordinator.USER_VAD_LOOKBACK_MS
        ),
    )
    if task.turn_tracking_observer is None:
        raise RuntimeError("Transcript logging requires turn tracking to be enabled")
    transcript_log_coordinator.attach_turn_tracking_observer(
        task.turn_tracking_observer
    )
    if user_vad_analyzer and getattr(user_vad_analyzer, "dynamic_tracker", None):
        user_vad_analyzer.dynamic_tracker.attach_turn_tracking_observer(
            task.turn_tracking_observer
        )

    for runtime_session in integration_runtime_sessions:
        runtime_session.attach(task)
        logger.info(
            "[integrations] attached runtime session '{}' for workflow run {}",
            runtime_session.name,
            workflow_run_id,
        )

    # Now set the task and transport output on the engine
    engine.set_task(task)
    engine.set_transport_output(transport.output())

    feedback_observer_ref: list[RealtimeFeedbackObserver] = []

    def _get_live_backlog() -> list[dict]:
        events = in_memory_logs_buffer.get_events()
        if feedback_observer_ref:
            active_bot = feedback_observer_ref[0].get_active_bot_event()
            if active_bot is not None:
                return [*events, active_bot]
        return events

    def _on_log_append(event: dict) -> None:
        if (
            feedback_observer_ref
            and event.get("type") == "rtf-bot-text"
            and not (event.get("payload") or {}).get("streaming")
        ):
            feedback_observer_ref[0].clear_active_bot_buffer()
        live_publisher.publish(event)

    live_publisher = LiveCallPublisher(
        workflow_run_id=workflow_run_id,
        get_backlog_fn=_get_live_backlog,
    )
    in_memory_logs_buffer.set_on_append(_on_log_append)
    await live_publisher.start()

    live_audio_publisher = LiveAudioPublisher(
        workflow_run_id=workflow_run_id,
        sample_rate=audio_config.pipeline_sample_rate if audio_config else 16000,
        set_tap_fn=audio_buffer.set_live_audio_callback,
        get_offset_ms_fn=_get_audio_offset_ms,
    )
    await live_audio_publisher.start()

    # Add the observer before initialization so early ErrorFrames are not missed.
    feedback_observer = RealtimeFeedbackObserver(
        ws_sender=ws_sender,
        logs_buffer=in_memory_logs_buffer,
        audio_offset_fn=_get_audio_offset_ms,
        live_publisher=live_publisher,
    )
    feedback_observer_ref.append(feedback_observer)
    task.add_observer(feedback_observer)

    # Initialize the engine to set the initial context with
    # System Prompt and Tools
    await engine.initialize()

    # Register latency observer to log user-to-bot response latency
    if task.user_bot_latency_observer:

        @task.user_bot_latency_observer.event_handler("on_latency_measured")
        async def on_latency_measured(observer, latency_seconds):
            message = {
                "type": RealtimeFeedbackType.LATENCY_MEASURED.value,
                "payload": {
                    "latency_seconds": latency_seconds,
                },
            }
            if ws_sender:
                try:
                    ws_message = message
                    if in_memory_logs_buffer.current_node_id:
                        ws_message = {
                            **message,
                            "node_id": in_memory_logs_buffer.current_node_id,
                            "node_name": in_memory_logs_buffer.current_node_name,
                        }
                    await ws_sender(ws_message)
                except Exception as e:
                    logger.debug(f"Failed to send latency via WebSocket: {e}")
            try:
                await in_memory_logs_buffer.append(message)
            except Exception as e:
                logger.error(f"Failed to append latency to logs buffer: {e}")

    # Register turn log handlers for all call types (WebRTC and telephony)
    register_turn_log_handlers(
        transcript_log_coordinator,
        user_context_aggregator,
        assistant_context_aggregator,
        audio_offset_fn=_get_audio_offset_ms,
    )

    # Register event handlers — resolve provider_id for PostHog tracking
    if not user_provider_id:
        user_obj = await db_client.get_user_by_id(user_id)
        user_provider_id = str(user_obj.provider_id) if user_obj else None
    in_memory_audio_buffer = register_event_handlers(
        task,
        transport,
        workflow_run_id,
        engine=engine,
        audio_buffer=audio_buffer,
        in_memory_logs_buffer=in_memory_logs_buffer,
        transcript_log_coordinator=transcript_log_coordinator,
        pipeline_metrics_aggregator=pipeline_metrics_aggregator,
        audio_config=audio_config,
        pre_call_fetch_task=pre_call_fetch_task,
        user_provider_id=user_provider_id,
        integration_runtime_sessions=integration_runtime_sessions,
        include_transcript_end_timestamps=include_transcript_end_timestamps,
        live_publisher=live_publisher,
        live_audio_publisher=live_audio_publisher,
    )

    register_audio_data_handler(audio_buffer, workflow_run_id, in_memory_audio_buffer)

    dtmf_listener_task = None
    if dtmf_queue is not None:
        async def _dtmf_queue_listener():
            try:
                while True:
                    digit = await dtmf_queue.get()
                    if digit is None:
                        break
                    await _wrapped_dtmf_callback(digit)
            except asyncio.CancelledError:
                pass

        dtmf_listener_task = asyncio.create_task(_dtmf_queue_listener())

    try:
        # Run the pipeline with a hard ceiling watchdog
        # max_call_duration_seconds + 30s grace period for callback variable extraction and hangup
        hard_timeout = (
            max_call_duration_seconds + 30.0 if max_call_duration_seconds > 0 else None
        )
        if hard_timeout:
            try:
                await asyncio.wait_for(run_pipeline_worker(task), timeout=hard_timeout)
            except (TimeoutError, asyncio.TimeoutError):
                logger.error(
                    f"Hard call duration timeout ({hard_timeout}s) exceeded for run {workflow_run_id}. Force terminating pipeline."
                )
                await task.cancel(reason="max_call_duration_exceeded")
        else:
            await run_pipeline_worker(task)
        logger.info(f"Task completed for run {workflow_run_id}")
    except asyncio.CancelledError:
        logger.warning("Received CancelledError in _run_pipeline")
    finally:
        await live_publisher.close(emit_call_ended=True)
        await live_audio_publisher.close(emit_call_ended=True)
        if voicemail_mailbox_task and not voicemail_mailbox_task.done():
            voicemail_mailbox_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await voicemail_mailbox_task
        if dtmf_listener_task:
            dtmf_listener_task.cancel()
        if _llm_warmup_task and not _llm_warmup_task.done():
            _llm_warmup_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await _llm_warmup_task
        # Close MCP sessions here, not in engine.cleanup(). The anyio cancel
        # scopes opened by MCPClient.start() in engine.initialize() are
        # task-affine; this finally runs in the same task as initialize(),
        # whereas engine.cleanup() runs in a pipecat event-handler task.
        await engine.close_mcp_sessions()
        await feedback_observer.cleanup()
        # DEMO-ONLY cleanup: remove from live buffer registry and close SSE fan-out
        unregister_live_buffer(workflow_run_id)
        close_live_event_bus(workflow_run_id)
        logger.debug(f"Cleaned up context providers for workflow run {workflow_run_id}")
