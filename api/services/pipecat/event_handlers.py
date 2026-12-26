import asyncio

from api.db import db_client
from api.enums import PostHogEvent, WorkflowRunState
from api.services.campaign.circuit_breaker import circuit_breaker
from api.services.integrations import IntegrationRuntimeSession
from api.services.pipecat.audio_config import AudioConfig
from api.services.pipecat.audio_playback import play_audio_loop
from api.services.pipecat.in_memory_buffers import (
    InMemoryLogsBuffer,
    InMemoryRecordingBuffers,
)
from api.services.pipecat.pipeline_metrics_aggregator import PipelineMetricsAggregator
from api.services.pipecat.tracing_config import get_trace_url
from api.services.pipecat.transcript_log_coordinator import TranscriptLogCoordinator
from api.services.posthog_client import capture_event
from api.services.workflow.initial_context import merge_external_initial_context
from api.services.workflow.pipecat_engine import PipecatEngine
from api.services.workflow_run_artifacts import upload_workflow_run_artifacts
from api.tasks.arq import enqueue_job
from api.tasks.function_names import FunctionNames
from loguru import logger

from pipecat.frames.frames import (
    ErrorFrame,
    Frame,
)
from pipecat.pipeline.worker import PipelineWorker
from pipecat.processors.audio.audio_buffer_processor import AudioBufferProcessor
from pipecat.utils.enums import EndTaskReason


async def _capture_call_event(
    workflow_run_id: int,
    user_provider_id: str | None,
    event: str,
    extra_properties: dict | None = None,
) -> None:
    """Look up workflow_run for call metadata and fire a PostHog event.
    Meant to be run via asyncio.create_task() so it never blocks the pipeline."""
    try:
        workflow_run = await db_client.get_workflow_run_by_id(workflow_run_id)
        properties = {
            "workflow_run_id": workflow_run_id,
            "workflow_id": workflow_run.workflow_id if workflow_run else None,
            "call_type": workflow_run.mode if workflow_run else None,
            "call_direction": (
                (workflow_run.initial_context or {}).get("direction", "outbound")
                if workflow_run
                else None
            ),
        }
        if extra_properties:
            properties.update(extra_properties)
        capture_event(
            distinct_id=user_provider_id,
            event=event,
            properties=properties,
        )
    except Exception:
        logger.exception(f"Background PostHog capture failed for '{event}'")


def register_event_handlers(
    task: PipelineWorker,
    transport,
    workflow_run_id: int,
    engine: PipecatEngine,
    audio_buffer: AudioBufferProcessor,
    in_memory_logs_buffer: InMemoryLogsBuffer,
    transcript_log_coordinator: TranscriptLogCoordinator,
    pipeline_metrics_aggregator: PipelineMetricsAggregator,
    audio_config=AudioConfig,
    pre_call_fetch_task: asyncio.Task | None = None,
    user_provider_id: str | None = None,
    integration_runtime_sessions: list[IntegrationRuntimeSession] | None = None,
    include_transcript_end_timestamps: bool = False,
    live_publisher=None,
    live_audio_publisher=None,
):
    """Register all event handlers for transport and task events.

    Returns:
        In-memory recording buffers for use by other handlers.
    """
    # Initialize in-memory buffers with proper audio configuration
    sample_rate = audio_config.pipeline_sample_rate if audio_config else 16000
    num_channels = 1  # Pipeline audio is always mono

    logger.debug(
        f"Initializing audio buffer for workflow {workflow_run_id} "
        f"with sample_rate={sample_rate}Hz, channels={num_channels}"
    )

    in_memory_audio_buffers = InMemoryRecordingBuffers(
        workflow_run_id=workflow_run_id,
        sample_rate=sample_rate,
        num_channels=num_channels,
    )
    # Track both events to ensure the initial response is only triggered after both occur
    ready_state = {
        "pipeline_started": False,
        "client_connected": False,
        "initial_response_triggered": False,
    }

    async def maybe_trigger_initial_response():
        """Start the conversation after both pipeline_started and client_connected events.

        If a pre-call fetch is in progress, plays a ringer while waiting for the
        response, then merges the result into the call context before proceeding.
        """
        if (
            ready_state["pipeline_started"]
            and ready_state["client_connected"]
            and not ready_state["initial_response_triggered"]
        ):
            ready_state["initial_response_triggered"] = True

            asyncio.create_task(
                _capture_call_event(
                    workflow_run_id, user_provider_id, PostHogEvent.CALL_STARTED
                )
            )

            # Wait for pre-call fetch if in progress, playing ringer meanwhile
            if pre_call_fetch_task is not None:
                if not pre_call_fetch_task.done():
                    logger.info(
                        "Pre-call fetch still in progress, playing ringer while waiting"
                    )
                    stop_ringer = asyncio.Event()
                    sample_rate = audio_config.pipeline_sample_rate or 16000
                    ringer_task = asyncio.create_task(
                        play_audio_loop(
                            stop_event=stop_ringer,
                            sample_rate=sample_rate,
                            queue_frame=transport.output().queue_frame,
                        )
                    )
                    try:
                        fetch_result = await pre_call_fetch_task
                    finally:
                        stop_ringer.set()
                        await ringer_task
                else:
                    fetch_result = pre_call_fetch_task.result()

                if fetch_result:
                    engine._call_context_vars = merge_external_initial_context(
                        engine._call_context_vars, fetch_result
                    )
                    try:
                        await db_client.update_workflow_run(
                            workflow_run_id,
                            initial_context={**engine._call_context_vars},
                        )
                    except Exception as e:
                        logger.error(f"Failed to persist pre-call fetch context: {e}")
                    logger.info(
                        f"Pre-call fetch complete, merged keys: "
                        f"{list(fetch_result.keys())}"
                    )

            # Determine which node to start at based on callback_resume_mode
            resume_mode = engine._call_context_vars.get("callback_resume_mode", "fresh")
            is_callback = engine._call_context_vars.get("is_callback", False)
            nodes_visited = engine._call_context_vars.get("gathered_context", {}).get("nodes_visited", [])

            if is_callback and resume_mode == "last_node" and nodes_visited:
                # nodes_visited stores node NAMES (labels), but workflow.nodes is keyed by ID
                # Build a reverse map: name → id
                name_to_id = {
                    node.name: node_id
                    for node_id, node in engine.workflow.nodes.items()
                    if node.name
                }
                # Walk backwards through visited nodes, pick the last one that still exists
                start_node_id = engine.workflow.start_node_id
                for node_name in reversed(nodes_visited):
                    node_id = name_to_id.get(node_name)
                    if node_id and node_id in engine.workflow.nodes:
                        start_node_id = node_id
                        logger.debug(f"[CALLBACK DEBUG] Resuming from last visited node: '{node_name}' (id={node_id!r})")
                        break
                else:
                    logger.debug(f"[CALLBACK DEBUG] No matching node found in nodes_visited={nodes_visited}, starting fresh")
            else:
                start_node_id = engine.workflow.start_node_id

            await engine.set_node(start_node_id)
            await engine.queue_node_opening(
                node_id=start_node_id,
                previous_node_id=None,
                generate_if_no_greeting=True,
            )

    @transport.event_handler("on_client_connected")
    async def on_client_connected(_transport, _participant):
        logger.debug("In on_client_connected callback handler")
        await audio_buffer.start_recording()
        ready_state["client_connected"] = True
        await maybe_trigger_initial_response()

    @transport.event_handler("on_client_disconnected")
    async def on_client_disconnected(_transport, _participant):
        call_disposed = engine.is_call_disposed()

        logger.debug(
            f"In on_client_disconnected callback handler. Call disposed: {call_disposed}"
        )

        # Notify live viewers immediately that call is ending and stop live audio
        if live_publisher is not None:
            live_publisher.publish_call_ending()
        if live_audio_publisher is not None:
            await live_audio_publisher.close(emit_call_ended=True)

        # Stop recordings and flush any in-progress spoken turn so Layer 2 sees the complete transcript
        await audio_buffer.stop_recording()
        await transcript_log_coordinator.flush()

        await engine.end_call_with_reason(
            EndTaskReason.USER_HANGUP.value, abort_immediately=True
        )

    @task.event_handler("on_pipeline_started")
    async def on_pipeline_started(_task: PipelineWorker, _frame: Frame):
        logger.debug("In on_pipeline_started callback handler")
        ready_state["pipeline_started"] = True
        await maybe_trigger_initial_response()

    @task.event_handler("on_pipeline_error")
    async def on_pipeline_error(_task: PipelineWorker, frame: Frame):
        # Pipecat emits recoverable ErrorFrames for reconnect/retry paths.  The
        # observer classifies them, but only fatal frames should dispose the call.
        if isinstance(frame, ErrorFrame) and not frame.fatal:
            return
        if not isinstance(frame, ErrorFrame):
            logger.warning(
                f"Pipeline error for workflow run {workflow_run_id}: {frame}"
            )
        try:
            workflow_run = await db_client.get_workflow_run_by_id(workflow_run_id)
            if workflow_run and workflow_run.campaign_id:
                await circuit_breaker.record_and_evaluate(
                    campaign_id=workflow_run.campaign_id,
                    is_failure=True,
                    workflow_run_id=workflow_run_id,
                    reason="pipeline_error",
                )
            asyncio.create_task(
                _capture_call_event(
                    workflow_run_id,
                    user_provider_id,
                    PostHogEvent.CALL_FAILED,
                    extra_properties={"error_reason": "pipeline_error"},
                )
            )
        except Exception as e:
            logger.error(f"Error recording circuit breaker failure: {e}", exc_info=True)

        await engine.end_call_with_reason(
            EndTaskReason.PIPELINE_ERROR.value, abort_immediately=True
        )
        if live_publisher is not None:
            live_publisher.publish_call_ending()

    @task.event_handler("on_pipeline_finished")
    async def on_pipeline_finished(
        task: PipelineWorker,
        _frame: Frame,
    ):
        logger.debug("In on_pipeline_finished callback handler")

        # Turn and feedback observers run on independent queues. Drain them
        # before finalizing immutable transcripts and taking the DB snapshot.
        await task.wait_for_observers()
        await transcript_log_coordinator.flush()

        workflow_run = await db_client.get_workflow_run_by_id(workflow_run_id)

        # Stop recordings
        await audio_buffer.stop_recording()

        # Safety flush: if end_call_with_reason raced or WS closed abruptly, ensure
        # final node variable extraction still runs before snapshotting gathered_context.
        if not getattr(engine, "_final_extraction_done", True):
            try:
                pre_gc = await engine.get_gathered_context()
                pre_disp = str(pre_gc.get("call_disposition") or "").lower()
                if pre_disp not in ("voicemail_detected", "voicemail", "pipeline_error", "carrier_loopback"):
                    await asyncio.wait_for(
                        engine.perform_final_variable_extraction(),
                        timeout=5.0,
                    )
            except Exception as ext_exc:
                logger.warning(f"Pre-snapshot final variable extraction failed: {ext_exc}")

        gathered_context = await engine.get_gathered_context()

        # Add trace URL if available (must be done before conversation tracing ends)
        if task.turn_trace_observer:
            trace_id = task.turn_trace_observer.get_trace_id()
            if trace_id:
                trace_url = get_trace_url(trace_id)
                if trace_url:
                    gathered_context["trace_url"] = trace_url
                    logger.debug(f"Added trace URL to gathered_context: {trace_url}")

        # also consider existing gathered context in workflow_run (preserve carrier AMD tags)
        db_gathered = (workflow_run.gathered_context if workflow_run else None) or {}
        db_tags = list(db_gathered.get("call_tags", []) or [])
        engine_tags = list(gathered_context.get("call_tags", []) or [])
        gathered_context = {**db_gathered, **gathered_context}

        # Set user_speech call tag
        call_tags = list(dict.fromkeys([*db_tags, *engine_tags]))

        try:
            has_user_speech = in_memory_logs_buffer.contains_user_speech()
        except Exception:
            has_user_speech = False

        if has_user_speech and "user_speech" not in call_tags:
            call_tags.append("user_speech")

        # Append any keys from gathered_context that start with 'tag_' to call_tags
        for key in gathered_context:
            if key.startswith("tag_") and key not in call_tags:
                call_tags.append(gathered_context[key])

        gathered_context["call_tags"] = call_tags

        # Store disposition code in workflow for dynamic filtering
        disposition_code = gathered_context.get("mapped_call_disposition")
        if disposition_code and workflow_run:
            try:
                await db_client.add_call_disposition_code(
                    workflow_run.workflow_id, disposition_code
                )
            except Exception as e:
                logger.error(
                    f"Error storing disposition code in workflow: {e}",
                    exc_info=True,
                )

        # Clean up engine resources (including voicemail detector)
        integration_logs: dict[str, object] = {}
        for runtime_session in integration_runtime_sessions or []:
            try:
                session_logs = await runtime_session.on_call_finished(
                    gathered_context=gathered_context
                )
                if session_logs:
                    integration_logs.update(session_logs)
            except Exception as e:
                logger.error(
                    f"Error finalizing integration runtime session '{runtime_session.name}': {e}",
                    exc_info=True,
                )

        await engine.cleanup()

        # ------------------------------------------------------------------
        # Close Smart-Turn WebSocket if the transport's analyzer supports it
        # ------------------------------------------------------------------
        try:
            turn_analyzer = None

            # Most transports store their params (with turn_analyzer) directly.
            if hasattr(transport, "_params") and transport._params:
                turn_analyzer = getattr(transport._params, "turn_analyzer", None)

            # Fallback: some transports expose params through input() instance.
            if turn_analyzer is None and hasattr(transport, "input"):
                try:
                    input_transport = transport.input()
                    if input_transport and hasattr(input_transport, "_params"):
                        turn_analyzer = getattr(
                            input_transport._params, "turn_analyzer", None
                        )
                except Exception:
                    pass

            if turn_analyzer and hasattr(turn_analyzer, "close"):
                await turn_analyzer.close()
                logger.debug("Closed turn analyzer websocket")
        except Exception as exc:
            logger.warning(f"Failed to close Smart-Turn analyzer gracefully: {exc}")

        usage_info = pipeline_metrics_aggregator.get_all_usage_metrics_serialized()

        # If STT usage is empty, record full duplex audio duration for the configured STT model
        if not usage_info.get("stt") and workflow_run and workflow_run.initial_context:
            rc = workflow_run.initial_context.get("runtime_configuration") or {}
            stt_p = rc.get("stt_provider")
            stt_m = rc.get("stt_model")
            dur = usage_info.get("call_duration_seconds", 0)
            if stt_p or stt_m:
                stt_key = f"{stt_p or 'sarvam'}|||{stt_m or 'saaras:v4'}"
                usage_info["stt"] = {stt_key: {"audio_seconds": float(dur)}}

        logger.debug(
            f"Usage metrics: {usage_info}, Gathered context: {gathered_context}"
        )

        await db_client.update_workflow_run(
            run_id=workflow_run_id,
            usage_info=usage_info,
            gathered_context=gathered_context,
            is_completed=True,
            state=WorkflowRunState.COMPLETED.value,
        )

        if (
            workflow_run
            and workflow_run.campaign_id is not None
            and (
                disposition_code == "carrier_loopback"
                or "carrier_loopback" in call_tags
            )
        ):
            try:
                from api.services.campaign.campaign_event_publisher import (
                    get_campaign_event_publisher,
                )

                publisher = await get_campaign_event_publisher()
                await publisher.publish_retry_needed(
                    workflow_run_id=workflow_run_id,
                    reason="carrier_loopback",
                    campaign_id=workflow_run.campaign_id,
                    queued_run_id=workflow_run.queued_run_id,
                )
            except Exception as e:
                logger.error(f"Error publishing carrier_loopback retry event: {e}")

        asyncio.create_task(
            _capture_call_event(
                workflow_run_id, user_provider_id, PostHogEvent.CALL_COMPLETED
            )
        )

        logs_update: dict[str, object] = {}
        if not in_memory_logs_buffer.is_empty:
            try:
                feedback_events = in_memory_logs_buffer.get_events()
                logs_update["realtime_feedback_events"] = feedback_events
                logger.debug(
                    f"Saved {len(feedback_events)} feedback events to workflow run logs"
                )
            except Exception as e:
                logger.error(f"Error saving realtime feedback logs: {e}", exc_info=True)
        else:
            logger.debug("Logs buffer is empty, skipping save")

        logs_update.update(integration_logs)

        if logs_update:
            try:
                await db_client.update_workflow_run(
                    run_id=workflow_run_id,
                    logs=logs_update,
                )
            except Exception as e:
                logger.error(f"Error saving workflow run logs: {e}", exc_info=True)

        # Upload artifacts straight from the in-memory buffers so nothing has
        # to cross a process/host boundary via temp files. Must complete
        # before the completion job is enqueued so QA and webhooks see the
        # artifacts in storage.
        try:
            mixed_audio_wav = None
            user_audio_wav = None
            bot_audio_wav = None

            if not in_memory_audio_buffers.mixed.is_empty:
                mixed_audio_wav = await in_memory_audio_buffers.mixed.to_wav_bytes()
            else:
                logger.debug("Audio buffer is empty, skipping upload")

            if not in_memory_audio_buffers.user.is_empty:
                user_audio_wav = await in_memory_audio_buffers.user.to_wav_bytes()
            else:
                logger.debug("User audio buffer is empty, skipping upload")

            if not in_memory_audio_buffers.bot.is_empty:
                bot_audio_wav = await in_memory_audio_buffers.bot.to_wav_bytes()
            else:
                logger.debug("Bot audio buffer is empty, skipping upload")

            transcript_text = in_memory_logs_buffer.generate_transcript_text(
                include_end_timestamps=include_transcript_end_timestamps
            )
            if not transcript_text:
                logger.debug("No transcript events in logs buffer, skipping upload")

            await upload_workflow_run_artifacts(
                workflow_run_id,
                mixed_audio_wav=mixed_audio_wav,
                user_audio_wav=user_audio_wav,
                bot_audio_wav=bot_audio_wav,
                transcript_text=transcript_text,
            )
        except Exception as e:
            logger.error(f"Error uploading call artifacts: {e}", exc_info=True)

        # Combined task: runs integrations (including QA), then calculates
        # cost (so QA token usage is captured in usage_info)
        await enqueue_job(
            FunctionNames.PROCESS_WORKFLOW_COMPLETION,
            workflow_run_id,
        )

        if live_publisher is not None:
            await live_publisher.close(emit_call_ended=True)
        if live_audio_publisher is not None:
            await live_audio_publisher.close(emit_call_ended=True)

    # Return the buffer so it can be passed to other handlers
    return in_memory_audio_buffers


def register_audio_data_handler(
    audio_buffer: AudioBufferProcessor,
    workflow_run_id,
    in_memory_buffers: InMemoryRecordingBuffers,
):
    """Register event handler for audio data"""
    logger.debug(f"Registering audio data handler for workflow run {workflow_run_id}")

    @audio_buffer.event_handler("on_audio_data")
    async def on_audio_data(buffer, audio, sample_rate, num_channels):
        if not audio:
            return

        try:
            await in_memory_buffers.mixed.append(audio)
        except MemoryError as e:
            logger.error(f"Mixed audio buffer full: {e}")

    @audio_buffer.event_handler("on_track_audio_data")
    async def on_track_audio_data(
        buffer, user_audio, bot_audio, sample_rate, num_channels
    ):
        try:
            if user_audio:
                await in_memory_buffers.user.append(user_audio)
            if bot_audio:
                await in_memory_buffers.bot.append(bot_audio)
        except MemoryError as e:
            logger.error(f"Track audio buffer full: {e}")
