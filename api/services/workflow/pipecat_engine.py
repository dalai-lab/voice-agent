from collections.abc import Awaitable, Callable
from typing import TYPE_CHECKING, Any, Literal, Optional, Union

from api.db import db_client
from api.enums import ToolCategory
from api.schemas.workflow_configurations import (
    DEFAULT_TURN_SILENCE_TIMEOUT_SECS,
    MAX_TURN_SILENCE_TIMEOUT_SECS,
    MIN_TURN_SILENCE_TIMEOUT_SECS,
)
from api.services.pipecat.audio_playback import play_audio
from api.services.workflow.workflow_graph import Node, WorkflowGraph
from pipecat.adapters.schemas.tools_schema import ToolsSchema
from pipecat.metrics.metrics import LLMUsageMetricsData
from pipecat.frames.frames import (
    BotStartedSpeakingFrame,
    BotStoppedSpeakingFrame,
    CancelFrame,
    EndFrame,
    FunctionCallResultProperties,
    LLMContextFrame,
    LLMMessagesAppendFrame,
    TTSSpeakFrame,
    UserStartedSpeakingFrame,
    UserStoppedSpeakingFrame,
)
from pipecat.pipeline.worker import PipelineWorker
from pipecat.processors.aggregators.llm_context import LLMContext
from pipecat.services.llm_service import FunctionCallParams
from pipecat.services.settings import LLMSettings
from pipecat.utils.enums import EndTaskReason

from api.errors.failure import (
    classify_exception,
    failure_metadata_for_processor,
    log_failure,
)
if TYPE_CHECKING:
    from pipecat.frames.frames import Frame
    from pipecat.services.anthropic.llm import AnthropicLLMService
    from pipecat.services.google.llm import GoogleLLMService
    from pipecat.services.openai.llm import OpenAILLMService
    from pipecat.utils.tracing.tracing_context import TracingContext

    LLMService = Union[OpenAILLMService, AnthropicLLMService, GoogleLLMService]

import asyncio
import json
import os

from api.services.managed_model_services import MPS_CORRELATION_ID_CONTEXT_KEY
from api.services.pipecat.realtime_feedback_events import DTMFLogFrame
from api.services.workflow import pipecat_engine_callbacks as engine_callbacks
from api.services.workflow.mcp_tool_session import McpToolSession
from api.services.workflow.pipecat_engine_context_composer import (
    compose_functions_for_node,
    compose_system_prompt_for_node,
)
from api.services.workflow.pipecat_engine_context_summarizer import (
    ContextSummarizationManager,
)
from api.services.workflow.pipecat_engine_custom_tools import (
    CustomToolManager,
)
from api.services.workflow.pipecat_engine_variable_extractor import (
    VariableExtractionManager,
)
from api.services.workflow.tools.knowledge_base import (
    retrieve_from_knowledge_base,
)
from api.utils.template_renderer import render_template
from loguru import logger


class PipecatEngine:
    def __init__(
        self,
        *,
        task: PipelineWorker | None = None,
        llm: Optional["LLMService"] = None,
        inference_llm: Optional["LLMService"] = None,
        variable_extraction_llm: Optional["LLMService"] = None,
        context: LLMContext | None = None,
        workflow: WorkflowGraph,
        call_context_vars: dict,
        workflow_run_id: int | None = None,
        node_transition_callback: Callable[[str, str, str | None, str | None, bool], Awaitable[None]] | None = None,
        embeddings_api_key: str | None = None,
        embeddings_model: str | None = None,
        embeddings_base_url: str | None = None,
        embeddings_provider: str | None = None,
        embeddings_endpoint: str | None = None,
        embeddings_api_version: str | None = None,
        has_recordings: bool = False,
        context_compaction_enabled: bool = False,
        enable_dtmf: bool = False,
        cross_node_variable_injection_enabled: bool = False,
        pipeline_metrics_aggregator: Any | None = None,
        base_turn_silence_timeout_secs: float = DEFAULT_TURN_SILENCE_TIMEOUT_SECS,
        stack_tier: str | None = None,
        silence_timeout_callback: Callable[[float], None] | None = None,
    ):
        self.task = task
        self.llm = llm
        self._pipeline_metrics_aggregator = pipeline_metrics_aggregator
        # LLM used for out-of-band inference (variable extraction, context
        # summarization). Falls back to the dedicated variable extraction LLM,
        # then the pipeline LLM when not provided. In realtime mode the pipeline
        # LLM is a speech-to-speech service that does not implement run_inference,
        # so a separate text LLM must be passed in.
        self.inference_llm = inference_llm or variable_extraction_llm or llm
        # Variable extraction can use a separately tagged managed-model client
        # without rerouting normal conversation or context-summarization calls.
        self.variable_extraction_llm = variable_extraction_llm or self.inference_llm
        self.context = context
        self.workflow = workflow
        self._call_context_vars = call_context_vars
        self._workflow_run_id = workflow_run_id
        self._node_transition_callback = node_transition_callback
        self._base_turn_silence_timeout_secs: float = float(base_turn_silence_timeout_secs)
        self._stack_tier: str | None = stack_tier
        self._silence_timeout_callback: Callable[[float], None] | None = silence_timeout_callback
        self._initialized = False
        self._call_disposed = False
        self._current_node: Node | None = None
        self._gathered_context: dict = {}
        self._user_response_timeout_task: asyncio.Task | None = None
        self._user_idle_handler = None
        self._pending_extraction_tasks: set[asyncio.Task] = set()
        self._dtmf_subscription_task: asyncio.Task | None = None
        self._enable_dtmf: bool = enable_dtmf
        self._cross_node_variable_injection_enabled: bool = cross_node_variable_injection_enabled
        self._dtmf_buffer: str = ""
        self._dtmf_timer_task: asyncio.Task | None = None
        self._dtmf_timeout_seconds: float = 3.0
        # True once a final (synchronous) extraction has run, so the end-of-call
        # and upstream-transfer paths don't redundantly re-extract the same
        # terminal state.
        self._final_extraction_done: bool = False

        # Atomic sequence counter and latest committed sequence tracking for extraction tasks
        self._extraction_sequence_id: int = 0
        self._latest_committed_seq: dict[str, int] = {}

        # Will be set later in initialize() when we have
        # access to _context
        self._variable_extraction_manager = None

        # Track current LLM reference text for TTS aggregation correction
        self._current_llm_generation_reference_text: str = ""

        # Controls whether user input should be muted
        self._mute_pipeline: bool = False

        # Mute state for queued TTSSpeakFrames (transition speech, custom tool messages)
        # "idle" = not muting, "waiting" = speech queued, "playing" = bot speaking it
        self._queued_speech_mute_state: str = "idle"

        # Tracks whether the bot is currently speaking (for allow_interrupt logic)
        self._bot_is_speaking: bool = False
        self._bot_stopped_speaking_event: asyncio.Event = asyncio.Event()

        # Interruptible EndCall state (active only when endCall.allow_interrupt=True)
        self._pre_end_node_id: str | None = None
        self._end_call_awaiting_tts_finish: bool = False
        self._end_call_tts_started: bool = False
        self._end_call_interrupted: bool = False
        self._end_call_interrupt_count: int = 0
        self._end_call_returning: bool = False
        self._end_call_fallback_timer: asyncio.Task | None = None
        self._end_call_post_tts_grace_task: asyncio.Task | None = None

        # Custom tool manager (initialized in initialize())
        self._custom_tool_manager: CustomToolManager | None = None

        # User context aggregator - stored so tools can subscribe to transcript events
        self._user_aggregator = None

        # Cached organization ID (resolved lazily from workflow run)
        self._organization_id: int | None = None

        # Open MCP tool sessions for this call, keyed by tool_uuid
        self._mcp_sessions: dict[str, McpToolSession] = {}

        # Embeddings configuration (passed from run_pipeline.py)
        self._embeddings_api_key: str | None = embeddings_api_key
        self._embeddings_model: str | None = embeddings_model
        self._embeddings_base_url: str | None = embeddings_base_url
        self._embeddings_provider: str | None = embeddings_provider
        self._embeddings_endpoint: str | None = embeddings_endpoint
        self._embeddings_api_version: str | None = embeddings_api_version

        # Audio configuration (set via set_audio_config from _run_pipeline)
        self._audio_config = None

        # Transport output processor for injecting audio directly into the
        # output, bypassing STT (set via set_transport_output from _run_pipeline)
        self._transport_output = None

        # Recording audio fetcher (set via set_fetch_recording_audio from _run_pipeline)
        self._fetch_recording_audio = None

        # True when the workflow has active recordings; enables recording
        # response mode instructions on all nodes for in-context learning.
        self._has_recordings: bool = has_recordings

        # Background context summarization on node transitions
        self._context_compaction_enabled: bool = context_compaction_enabled
        self._context_summarization_manager: ContextSummarizationManager | None = (
            None
        )

    def _next_extraction_seq(self) -> int:
        """Return the next monotonically increasing extraction task sequence ID."""
        self._extraction_sequence_id += 1
        return self._extraction_sequence_id

    async def _get_organization_id(self) -> int | None:
        """Get and cache the organization ID from workflow run."""
        if self._organization_id is None:
            self._organization_id = (
                await db_client.get_organization_id_by_workflow_run_id(
                    self._workflow_run_id
                )
            )
        return self._organization_id

    def _get_otel_context(self):
        """Extract the OTel Context from the task's TracingContext.

        Returns the turn-level context if available, otherwise the
        conversation-level context, or None.
        """
        tracing_ctx: TracingContext | None = getattr(
            self.task, "_tracing_context", None
        )
        if not tracing_ctx:
            return None
        return tracing_ctx.get_turn_context() or tracing_ctx.get_conversation_context()

    async def initialize(self):
        # TODO: May be set_node in a separate task so that we return from initialize immediately
        if self._initialized:
            logger.warning(f"{self.__class__.__name__} already initialized")
            return
        try:
            self._initialized = True

            # Helper that encapsulates variable extraction logic
            self._variable_extraction_manager = VariableExtractionManager(self)

            # Helper that encapsulates custom tool management
            self._custom_tool_manager = CustomToolManager(self)

            # Open persistent MCP server sessions for this call (degrades on failure)
            await self._open_mcp_sessions()

            # Helper that encapsulates context summarization
            if self._context_compaction_enabled:
                self._context_summarization_manager = ContextSummarizationManager(self)
                logger.info("[CONTEXT-COMPACTION] Context compaction enabled and manager initialized for this call")
            else:
                logger.debug("[CONTEXT-COMPACTION] Context compaction is disabled for this call")

            call_id = self._call_context_vars.get("call_id")
            if call_id:
                self._dtmf_subscription_task = asyncio.create_task(
                    self._listen_for_dtmf(call_id)
                )

            logger.debug(f"{self.__class__.__name__} initialized")
        except Exception as e:
            logger.error(f"Error initializing {self.__class__.__name__}: {e}")
            raise

    async def _listen_for_dtmf(self, call_id: str):
        """Listen for DTMF events and inject them into the LLM context."""
        try:
            from api.services.telephony.dtmf_manager import dtmf_manager
            
            async for event in dtmf_manager.subscribe_dtmf_events(call_id):
                logger.info(f"Pipeline received DTMF digit {event.digit} for call {call_id}")
                if self.task and self.context:
                    await self.handle_dtmf_event(event.digit)
        except asyncio.CancelledError:
            logger.debug("DTMF listener task cancelled")
        except Exception as e:
            logger.error(f"Error in DTMF listener: {e}")

    async def handle_dtmf_event(self, digit: str):
        """Handle a DTMF digit directly from the pipeline."""
        if not self._enable_dtmf:
            logger.debug(f"Pipeline received DTMF digit {digit}, but DTMF is disabled")
            return

        logger.info(f"Pipeline received DTMF digit {digit} directly from frame")
        
        if not self._dtmf_buffer and self.task:
            logger.debug("First DTMF digit received, pushing UserStartedSpeakingFrame to interrupt TTS.")
            await self.task.queue_frame(UserStartedSpeakingFrame())
            
        if self._dtmf_timer_task:
            self._dtmf_timer_task.cancel()
            
        if digit == "#":
            logger.info("DTMF terminator '#' received, flushing buffer immediately.")
            await self._flush_dtmf_buffer()
        else:
            self._dtmf_buffer += digit
            self._dtmf_timer_task = asyncio.create_task(self._dtmf_timer())

    async def _dtmf_timer(self):
        try:
            await asyncio.sleep(self._dtmf_timeout_seconds)
            logger.info(f"DTMF timer expired after {self._dtmf_timeout_seconds}s, flushing buffer.")
            await self._flush_dtmf_buffer()
        except asyncio.CancelledError:
            pass

    async def _flush_dtmf_buffer(self):
        if not self._dtmf_buffer:
            if self.task:
                await self.task.queue_frame(UserStoppedSpeakingFrame())
            return
            
        digits = self._dtmf_buffer
        self._dtmf_buffer = ""
        self._dtmf_timer_task = None
        
        logger.info(f"Flushing DTMF buffer to LLM: {digits}")
        
        if self.task and self.context:
            await self.task.queue_frame(DTMFLogFrame(digits=digits))
            await self.task.queue_frame(UserStoppedSpeakingFrame())
            dtmf_message = {
                "role": "system",
                "content": f"The caller pressed the keypad digits: {digits}"
            }
            self.context.add_message(dtmf_message)
            frame = LLMMessagesAppendFrame(
                messages=[dtmf_message],
                run_llm=True
            )
            await self.task.queue_frame(frame)

    async def _update_llm_context(self, system_prompt: str, functions: list[dict]):
        """Update LLM settings with the composed system prompt and tool list."""

        if functions:
            tools_schema = ToolsSchema(standard_tools=functions)
            self.context.set_tools(tools_schema)

        # For Gemini Live, set context on the LLM before _update_settings so that
        # _connect (triggered by reconnect) can read tools from it.
        if hasattr(self.llm, "_context") and not self.llm._context and self.context:
            self.llm._context = self.context

        await self.llm._update_settings(LLMSettings(system_instruction=system_prompt))

    def _format_prompt(self, prompt: str) -> str:
        """Render a prompt string, injecting both call-start context and any
        variables extracted by earlier nodes in the same call.

        The render context is built as:
            {**self._call_context_vars, "gathered_context": dict(self._gathered_context)}

        Key ordering is intentional:
        - ``_call_context_vars`` is spread first (may contain a "gathered_context"
          key carrying previous-run data, used for resume-node routing).
        - ``"gathered_context"`` is then overwritten with the live in-progress
          ``_gathered_context`` so that {{gathered_context.*}} references in
          node prompts always read from the current call's extraction output.

        A snapshot (dict copy) is taken to prevent any concurrent background
        extraction task from mutating the dict mid-render.

        Note: a node can only read variables extracted by nodes that have
        *already completed a transition away from them*.  A node cannot read
        its own extraction output in its own prompt because extraction fires
        when the LLM calls the transition function *out* of a node, which is
        after the node's prompt has already been rendered and used.
        """
        return render_template(prompt, self._build_render_context())

    def _build_render_context(self) -> dict[str, Any]:
        """Build the template variable context for prompts and voicemail messages."""
        if self._cross_node_variable_injection_enabled:
            return {
                **self._call_context_vars,
                "gathered_context": dict(self._gathered_context),
            }
        return dict(self._call_context_vars)

    async def _create_transition_func(
        self,
        name: str,
        transition_to_node: str,
        transition_speech: str | None = None,
        transition_speech_type: str | None = None,
        transition_speech_recording_id: str | None = None,
    ):
        async def transition_func(function_call_params: FunctionCallParams) -> None:
            """Inner function that handles the node change tool calls"""
            logger.info(f"LLM Function Call EXECUTED: {name}")
            logger.info(
                f"Function: {name} -> transitioning to node: {transition_to_node}"
            )
            logger.info(f"Arguments: {function_call_params.arguments}")

            try:
                # Perform variable extraction before transitioning to new node
                await self._perform_variable_extraction_if_needed(self._current_node)

                # Queue transition speech/audio before switching nodes
                speech_type = transition_speech_type or "text"
                if (
                    speech_type == "audio"
                    and transition_speech_recording_id
                    and self._fetch_recording_audio
                ):
                    logger.info(
                        f"Playing transition audio: {transition_speech_recording_id}"
                    )
                    self._queued_speech_mute_state = "waiting"
                    result = await self._fetch_recording_audio(
                        recording_pk=int(transition_speech_recording_id)
                    )
                    if result:
                        await play_audio(
                            result.audio,
                            sample_rate=self._audio_config.pipeline_sample_rate
                            if self._audio_config
                            else 16000,
                            queue_frame=self._transport_output.queue_frame,
                            transcript=result.transcript,
                            persist_to_logs=True,
                        )
                    else:
                        logger.warning(
                            f"Failed to fetch transition audio {transition_speech_recording_id}"
                        )
                elif transition_speech:
                    logger.info(f"Playing transition speech: {transition_speech}")
                    self._queued_speech_mute_state = "waiting"
                    await self.task.queue_frame(
                        TTSSpeakFrame(
                            transition_speech,
                            append_to_context=False,
                            persist_to_logs=True,
                        )
                    )

                # Set context for the new node, so that when the function call result
                # frame is received by LLMContextAggregator and an LLM generation
                # is done, we have updated context and functions
                await self.set_node(transition_to_node)

                async def on_context_updated() -> None:
                    """
                    pipecat framework will run this function after the function call result has been updated in the context.
                    This way, when we do set_node from within this function, and go for LLM completion with updated
                    system prompts, the context is updated with function call result.
                    """
                    # FIXME: There is a potential race condition, when we generate LLM Completion from UserContextAggregator
                    # with FunctionCallResultFrame and we call end_call_with_reason where we queue EndFrame or CancelFrame.
                    # If EndFrame reaches the LLM Processor before the ContextFrame, we might never run generation which
                    # might be intended

                    # Queue EndFrame if we just transitioned to EndNode (unless interruptible)
                    if self._current_node and self._current_node.is_end:
                        if (
                            self._current_node.allow_interrupt
                            and self._end_call_interrupt_count
                            < self._MAX_END_CALL_INTERRUPTS
                        ):
                            self._arm_interruptible_end_call()
                        else:
                            await self.end_call_with_reason(
                                EndTaskReason.USER_QUALIFIED.value
                            )

                result = {"status": "done"}

                properties = FunctionCallResultProperties(
                    on_context_updated=on_context_updated,
                )

                # Call results callback from the pipecat framework
                # so that a new llm generation can be triggred if
                # required
                await function_call_params.result_callback(
                    result, properties=properties
                )

            except Exception as e:
                logger.error(f"Error in transition function {name}: {e!s}")
                error_result = {"status": "error", "error": str(e)}
                await function_call_params.result_callback(error_result)

        return transition_func

    async def _register_transition_function_with_llm(
        self,
        name: str,
        transition_to_node: str,
        transition_speech: str | None = None,
        transition_speech_type: str | None = None,
        transition_speech_recording_id: str | None = None,
    ):
        logger.debug(
            f"Registering function {name} to transition to node {transition_to_node} with LLM"
        )

        # Create transition function
        transition_func = await self._create_transition_func(
            name,
            transition_to_node,
            transition_speech,
            transition_speech_type,
            transition_speech_recording_id,
        )

        # Register function with LLM
        self.llm.register_function(
            name,
            transition_func,
            is_node_transition=True,
        )

    async def _register_knowledge_base_function(
        self, document_uuids: list[str]
    ) -> None:
        """Register knowledge base retrieval function with the LLM.

        Args:
            document_uuids: List of document UUIDs to filter the search by
        """
        logger.debug(
            f"Registering knowledge base retrieval function with {len(document_uuids)} document(s)"
        )

        async def retrieve_kb_func(function_call_params: FunctionCallParams) -> None:
            logger.info("LLM Function Call EXECUTED: retrieve_from_knowledge_base")
            logger.info(f"Arguments: {function_call_params.arguments}")

            try:
                query = function_call_params.arguments.get("query", "")
                organization_id = await self._get_organization_id()

                if not organization_id:
                    raise ValueError(
                        "Organization ID not available for knowledge base retrieval"
                    )

                result = await retrieve_from_knowledge_base(
                    query=query,
                    organization_id=organization_id,
                    document_uuids=document_uuids,
                    limit=3,  # Return top 3 most relevant chunks
                    embeddings_api_key=self._embeddings_api_key,
                    embeddings_model=self._embeddings_model,
                    embeddings_base_url=self._embeddings_base_url,
                    embeddings_provider=self._embeddings_provider,
                    embeddings_endpoint=self._embeddings_endpoint,
                    embeddings_api_version=self._embeddings_api_version,
                    correlation_id=self._call_context_vars.get(
                        MPS_CORRELATION_ID_CONTEXT_KEY
                    ),
                    tracing_context=self._get_otel_context(),
                )

                await function_call_params.result_callback(result)

            except Exception as e:
                logger.error(f"Knowledge base retrieval failed: {e}")
                await function_call_params.result_callback(
                    {"error": str(e), "chunks": [], "query": query, "total_results": 0}
                )

        # Register the function with the LLM
        self.llm.register_function("retrieve_from_knowledge_base", retrieve_kb_func)

    async def _perform_variable_extraction_if_needed(
        self, node: Node | None, run_in_background: bool = True
    ) -> None:
        """Perform variable extraction if the node has extraction enabled.

        Args:
            node: The node to extract variables from.
            run_in_background: If True, runs extraction as a fire-and-forget task.
                If False, awaits the extraction synchronously.
        """
        if not (node and node.extraction_enabled and node.extraction_variables):
            return

        # Capture the current turn context for otel tracing
        # before creating the background task.
        parent_context = self._get_otel_context()

        extraction_prompt = self._format_prompt(node.extraction_prompt)
        extraction_variables = [
            v.model_copy(update={"prompt": self._format_prompt(v.prompt)})
            if v.prompt
            else v
            for v in node.extraction_variables
        ]

        seq_id = self._next_extraction_seq()

        async def _do_extraction():
            try:
                logger.info(
                    f"Starting variable extraction for node '{node.name}' ({len(extraction_variables)} vars)"
                )
                extracted_data = (
                    await self._variable_extraction_manager._perform_extraction(
                        extraction_variables, parent_context, extraction_prompt
                    )
                )
                if not isinstance(extracted_data, dict):
                    logger.warning(
                        f"Variable extraction for node {node.name} returned "
                        f"{type(extracted_data).__name__} instead of dict, "
                        f"skipping update. Data: {extracted_data}"
                    )
                    return

                # Non-destructive update: filter out None, empty strings, and string "null"
                valid_extracted = {
                    k: v
                    for k, v in extracted_data.items()
                    if v is not None
                    and v != ""
                    and not (isinstance(v, str) and v.strip().lower() == "null")
                }

                # Sequence generation ID tracking: prevent older tasks from overwriting fresher data
                extracted_variables = self._gathered_context.setdefault(
                    "extracted_variables", {}
                )
                for key, val in valid_extracted.items():
                    if (
                        key in self._latest_committed_seq
                        and seq_id < self._latest_committed_seq[key]
                    ):
                        logger.warning(
                            f"Discarding stale extraction result for {key} "
                            f"(task seq {seq_id} < latest {self._latest_committed_seq[key]})"
                        )
                        continue
                    self._gathered_context[key] = val
                    extracted_variables[key] = val
                    self._latest_committed_seq[key] = seq_id

                logger.debug(
                    f"Variable extraction completed for node: {node.name}. Extracted: {valid_extracted}"
                )
            except asyncio.CancelledError:
                logger.debug(
                    f"Variable extraction cancelled for node {node.name} due to caller disconnection or pipeline teardown."
                )
            except Exception as e:
                metadata = failure_metadata_for_processor(self.variable_extraction_llm)
                log_failure(
                    classify_exception(
                        e,
                        source=metadata.source,
                        provider=metadata.provider,
                        error_owner=metadata.error_owner,
                    ),
                    organization_id=self._organization_id,
                    workflow_run_id=self._workflow_run_id,
                    node_name=node.name,
                )

        if run_in_background:
            logger.debug(
                f"Scheduling background variable extraction for node: {node.name}"
            )
            task = asyncio.create_task(
                _do_extraction(), name=f"variable-extraction:{node.name}"
            )
            self._pending_extraction_tasks.add(task)
            task.add_done_callback(self._pending_extraction_tasks.discard)
        else:
            logger.debug(
                f"Performing synchronous variable extraction for node: {node.name}"
            )
            await _do_extraction()

    async def _await_pending_extractions(self, timeout: float = 30.0) -> None:
        """Await all in-flight background extraction tasks.

        Uses asyncio.wait() instead of asyncio.wait_for() so that tasks that
        exceed the timeout continue running in the background rather than being
        cancelled.  Cancelling them here would silently discard their extracted
        values and defeat the purpose of the synchronisation.

        Args:
            timeout: Maximum seconds to wait for pending extractions.
        """
        if not self._pending_extraction_tasks:
            return

        task_names = [t.get_name() for t in self._pending_extraction_tasks]
        logger.debug(
            f"Awaiting {len(self._pending_extraction_tasks)} pending extraction task(s): {task_names}"
        )
        start_time = asyncio.get_event_loop().time()

        # Snapshot the tasks; new tasks added during the wait are not our concern here.
        pending_snapshot = set(self._pending_extraction_tasks)

        done, still_pending = await asyncio.wait(pending_snapshot, timeout=timeout)

        elapsed = asyncio.get_event_loop().time() - start_time

        # Log any exceptions from completed tasks
        for task in done:
            exc = task.exception() if not task.cancelled() else None
            if exc is not None:
                logger.error(
                    f"Pending extraction task '{task.get_name()}' failed: {exc}"
                )

        if still_pending:
            incomplete = [t.get_name() for t in still_pending]
            logger.warning(
                f"Timed out waiting for pending extraction tasks after {timeout}s. "
                f"Incomplete tasks will continue running in the background: {incomplete}"
            )
        else:
            logger.debug(f"All pending extraction tasks completed in {elapsed:.2f}s")


    async def flush_variable_extraction(self) -> Optional[dict]:
        """Refresh extracted variables without marking the call finalized.

        This operation is intentionally repeatable. Transfer routing and
        external-PBX field mappings need current conversation values, but a
        failed transfer can return control to the agent and gather more input.
        """
        await self._await_pending_extractions()
        return await self._perform_variable_extraction_if_needed(
            self._current_node,
            run_in_background=False,
        )

    async def perform_final_variable_extraction(self) -> None:
        """Flush in-flight + current-node variable extraction synchronously.

        Awaits any background extractions still running from previous nodes,
        then runs the current node's extraction inline so callers that need the
        freshest extracted variables before acting can rely on them -- e.g.
        end_call_with_reason before disposing the call, or an external-PBX
        transfer that maps extracted variables into a provider lead update
        call before handing the customer off.

        Idempotent: only the first call does work. The external-PBX transfer
        runs this just before forwarding update_lead, so the subsequent
        end_call_with_reason would otherwise re-extract the same terminal state.
        """
        if self._final_extraction_done:
            logger.info("Final variable extraction already performed; skipping")
            return
        self._final_extraction_done = True
        logger.info(
            f"Running final variable extraction for node '{getattr(self._current_node, 'name', None)}'"
        )
        await self._await_pending_extractions()
        await self._perform_variable_extraction_if_needed(
            self._current_node, run_in_background=False
        )

    async def _setup_llm_context(self, node: Node) -> None:
        """Common method to set up LLM context"""
        if self._cross_node_variable_injection_enabled:
            # Flush any in-flight background variable extraction tasks from the
            # previous node before rendering this node's prompt.  This guarantees
            # that {{gathered_context.*}} references in the prompt resolve to
            # finalized values rather than a partial in-flight extraction result.
            #
            # Cost: zero when extraction is already done (asyncio.gather on
            # completed tasks returns immediately).  When extraction is still
            # running (e.g., the transition speech was very short), this adds
            # one await — but the extraction LLM call was already in flight, so
            # the actual delay is only the *remaining* tail of that call.
            await self._await_pending_extractions()

        # Set OTel span name for tracing
        try:
            self.context.set_otel_span_name(f"llm-{node.name}")
        except AttributeError:
            logger.warning("context has no set_otel_span_name method")

        # Register transition functions if not an end node
        if not node.is_end:
            for outgoing_edge in node.out_edges:
                await self._register_transition_function_with_llm(
                    outgoing_edge.get_function_name(),
                    outgoing_edge.target,
                    outgoing_edge.transition_speech,
                    outgoing_edge.data.transition_speech_type,
                    outgoing_edge.data.transition_speech_recording_id,
                )

        # Register custom tool handlers for this node
        if node.tool_uuids and self._custom_tool_manager:
            await self._custom_tool_manager.register_handlers(
                node.tool_uuids,
                mcp_tool_filters=getattr(node, "mcp_tool_filters", None),
            )

        # Register knowledge base retrieval handler if node has documents
        if node.document_uuids:
            await self._register_knowledge_base_function(node.document_uuids)

        # Compose prompt and functions via the context composer module
        system_prompt = compose_system_prompt_for_node(
            node=node,
            workflow=self.workflow,
            format_prompt=self._format_prompt,
            has_recordings=self._has_recordings,
        )

        functions = await compose_functions_for_node(
            node=node,
            custom_tool_manager=self._custom_tool_manager,
        )
        await self._update_llm_context(system_prompt, functions)

    def set_silence_timeout_callback(
        self,
        callback: Callable[[float], None] | None,
        *,
        base_turn_silence_timeout_secs: float | None = None,
        stack_tier: str | None = None,
    ) -> None:
        """Attach runtime callback invoked on node transitions to update silence timeout."""
        self._silence_timeout_callback = callback
        if base_turn_silence_timeout_secs is not None:
            self._base_turn_silence_timeout_secs = float(base_turn_silence_timeout_secs)
        if stack_tier is not None:
            self._stack_tier = stack_tier

    def _resolve_node_silence_timeout(self, node: Node) -> float:
        """Resolve effective turn silence timeout for a node, preserving bounds and tier floors."""
        raw = getattr(node, "turn_silence_timeout_secs", None)
        effective = float(raw) if raw is not None else self._base_turn_silence_timeout_secs
        if self._stack_tier == "standard":
            effective = max(effective, 1.2)
        return max(
            MIN_TURN_SILENCE_TIMEOUT_SECS,
            min(MAX_TURN_SILENCE_TIMEOUT_SECS, effective),
        )

    async def set_node(self, node_id: str, emit_transition_event: bool = True):
        """
        Simplified set_node implementation according to v2 PRD.
        """
        node = self.workflow.nodes[node_id]

        logger.debug(
            f"Executing node: name: {node.name} allow_interrupt: {node.allow_interrupt} is_end: {node.is_end}"
        )

        # Track previous node for transition event
        previous_node_name = self._current_node.name if self._current_node else None
        previous_node_id = self._current_node.id if self._current_node else None
        previous_node_was_end = bool(self._current_node and self._current_node.is_end)

        if node.is_end and previous_node_id and not previous_node_was_end:
            self._pre_end_node_id = previous_node_id
        elif not node.is_end:
            self._reset_end_call_interrupt_state(clear_pre_end=True)

        # Set current node for all nodes (including static ones) so STT mute filter works
        self._current_node = node

        if self._silence_timeout_callback is not None:
            try:
                target_silence = self._resolve_node_silence_timeout(node)
                self._silence_timeout_callback(target_silence)
            except Exception as e:
                logger.warning(f"Failed to update silence timeout for node '{node.name}': {e}")

        # Track visited nodes in gathered context for call tags
        nodes_visited = self._gathered_context.setdefault("nodes_visited", [])
        if node.name not in nodes_visited:
            nodes_visited.append(node.name)

        # Send node transition event if callback is provided
        if emit_transition_event and self._node_transition_callback:
            try:
                await self._node_transition_callback(
                    node_id,
                    node.name,
                    previous_node_id,
                    previous_node_name,
                    node.allow_interrupt,
                )
            except Exception as e:
                # Log but don't fail - feedback is non-critical
                logger.debug(f"Failed to send node transition event: {e}")

        # Handle start nodes
        if node.is_start:
            await self._handle_start_node(node)
        # Handle end nodes
        elif node.is_end:
            await self._handle_end_node(node)
        # Handle normal agent nodes
        else:
            await self._handle_agent_node(node)

        # Summarize context in background after non-start node transitions
        # to clean up tool calls from previous nodes
        if previous_node_id is not None and self._context_summarization_manager:
            self._context_summarization_manager.start()

    async def _handle_start_node(self, node: Node) -> None:
        """Handle start node execution."""
        # Check if delayed start is enabled
        if node.delayed_start:
            # Use configured duration or default to 3 seconds
            delay_duration = node.delayed_start_duration or 2.0
            logger.debug(
                f"Delayed start enabled - waiting {delay_duration} seconds before speaking"
            )
            await asyncio.sleep(delay_duration)

        # Setup LLM context with prompts and functions.
        await self._setup_llm_context(node)

    def get_node_greeting(self, node_id: str) -> tuple[str, str | None] | None:
        """Return the greeting info for a node, or None if not configured.

        Returns:
            A tuple of (greeting_type, value) where:
            - ("text", rendered_text) for text greetings spoken via TTS
            - ("audio", recording_id) for pre-recorded audio greetings
            Or None if no greeting is configured.
        """
        node = self.workflow.nodes.get(node_id)
        if not node:
            return None

        greeting_type = node.greeting_type or "text"

        if greeting_type == "audio" and node.greeting_recording_id:
            return ("audio", node.greeting_recording_id)

        if node.greeting:
            greeting_text = node.greeting
            return ("text", self._format_prompt(greeting_text))

        return None

    def get_start_greeting(self) -> tuple[str, str | None] | None:
        """Return the greeting info for the start node, or None if not configured."""
        return self.get_node_greeting(self.workflow.start_node_id)

    async def queue_node_opening(
        self,
        *,
        node_id: str,
        previous_node_id: str | None = None,
        generate_if_no_greeting: bool = False,
    ) -> Literal["none", "greeting", "llm"]:
        """Queue the opening behavior for a node.

        This is the shared source of truth for how a node begins once the
        engine is ready and the node has already been set on the context.

        Returns:
            "greeting" when a text/audio greeting was queued,
            "llm" when an initial LLM generation was queued,
            "none" when nothing was queued.
        """
        if previous_node_id != node_id:
            greeting_info = self.get_node_greeting(node_id)
            if greeting_info:
                greeting_type, greeting_value = greeting_info
                if (
                    greeting_type == "audio"
                    and greeting_value
                    and self._fetch_recording_audio
                    and self._transport_output is not None
                ):
                    logger.debug(f"Playing audio greeting recording: {greeting_value}")
                    result = await self._fetch_recording_audio(
                        recording_pk=int(greeting_value)
                    )
                    if result:
                        await play_audio(
                            result.audio,
                            sample_rate=self._audio_config.pipeline_sample_rate
                            if self._audio_config
                            else 16000,
                            queue_frame=self._transport_output.queue_frame,
                            transcript=result.transcript,
                            append_to_context=True,
                        )
                        return "greeting"
                    logger.warning(
                        f"Failed to fetch audio greeting {greeting_value}, "
                        "falling back to LLM generation"
                    )
                elif greeting_value and self.task is not None:
                    logger.debug("Playing text greeting via TTS")
                    # append_to_context=True so the assistant aggregator commits
                    # the greeting to the LLM context once TTS finishes; without
                    # it the LLM would re-greet on its first generation.
                    await self.task.queue_frame(
                        TTSSpeakFrame(greeting_value, append_to_context=True)
                    )
                    return "greeting"

        if (
            generate_if_no_greeting
            and self.llm is not None
            and self.context is not None
        ):
            logger.debug("Queueing initial LLM generation for node opening")
            # Queue after the voicemail detector in the live pipeline so the
            # detector can gate initial generations when needed.
            await self.llm.queue_frame(LLMContextFrame(self.context))
            return "llm"

        return "none"

    async def _handle_end_node(self, node: Node) -> None:
        """Handle end node execution."""
        # Setup LLM context with prompts and functions.
        await self._setup_llm_context(node)

    async def _handle_agent_node(self, node: Node) -> None:
        """Handle agent node execution."""
        # Setup LLM context with prompts and functions.
        await self._setup_llm_context(node)

    _LOGICAL_COMPLETION_SYSTEM_PROMPT = (
        "You are a post-call disposition classifier for voice AI phone calls.\n\n"
        "You are given the final turns of a call where the caller disconnected before an explicit end_call tool ran.\n"
        "The conversation may be in any language; evaluate meaning and conversational state, not specific keywords.\n\n"
        "Decide whether the call had logically finished before the caller hung up:\n"
        "- completed = true: The caller's request or the call's main objective was already resolved/delivered, "
        "and no required question or pending step from the agent was left unanswered when the caller disconnected.\n"
        "- completed = false: The caller disconnected before their request was resolved, while the agent was still "
        "waiting for required information or confirmation, during the opening greeting, or mid-task.\n\n"
        "Return ONLY valid JSON with no markdown:\n"
        '{"completed": true | false, "reason": "<max 12 words>"}'
    )

    def _extract_recent_conversation_turns(self, limit: int = 10) -> list[dict[str, str]]:
        """Extract the last `limit` non-empty user/assistant text turns.

        Prefers the live spoken transcript buffer (which includes in-progress bot
        speech flushed on disconnect before LLMAssistantAggregator commits to
        self.context.messages), falling back to self.context.messages.
        """
        if self._workflow_run_id:
            try:
                from api.services.pipecat.live_buffer_registry import get_live_buffer

                live_buf = get_live_buffer(self._workflow_run_id)
                if live_buf is not None and not live_buf.is_empty:
                    transcript_text = live_buf.generate_transcript_text()
                    parsed_turns: list[dict[str, str]] = []
                    for line in transcript_text.splitlines():
                        # Format: "[timestamp] user: text" or "[timestamp] assistant: text"
                        if "] user: " in line:
                            role = "user"
                            text = line.split("] user: ", 1)[1].strip()
                        elif "] assistant: " in line:
                            role = "assistant"
                            text = line.split("] assistant: ", 1)[1].strip()
                        else:
                            continue
                        if not text:
                            continue
                        if len(text) > 500:
                            text = text[:500] + "..."
                        parsed_turns.append({"role": role, "content": text})
                    if parsed_turns:
                        logger.info(
                            f"[Layer 2 DEBUG] run={self._workflow_run_id} source=live_buffer turns={len(parsed_turns)}"
                        )
                        return parsed_turns[-limit:]
                    logger.info(
                        f"[Layer 2 DEBUG] run={self._workflow_run_id} live_buffer had 0 parsed turns (raw_len={len(transcript_text)})"
                    )
                else:
                    logger.info(
                        f"[Layer 2 DEBUG] run={self._workflow_run_id} live_buffer missing or empty (buf={live_buf is not None})"
                    )
            except Exception as exc:
                logger.info(f"[Layer 2 DEBUG] run={self._workflow_run_id} live_buffer error: {exc}")

        raw_messages = list(getattr(self.context, "messages", []) or [])
        turns: list[dict[str, str]] = []
        for msg in raw_messages:
            role, content = VariableExtractionManager._get_role_and_content(msg)
            if role not in ("user", "assistant") or not content:
                continue
            text = content.strip()
            if not text:
                continue
            if len(text) > 500:
                text = text[:500] + "..."
            turns.append({"role": role, "content": text})
        return turns[-limit:]

    async def _run_out_of_band_llm(
        self, llm_service: Any, llm_ctx: LLMContext, system_instruction: str
    ) -> tuple[str | None, Any]:
        """Invoke run_inference_with_usage or run_inference on an LLM service."""
        if hasattr(llm_service, "run_inference_with_usage"):
            response, token_usage = await llm_service.run_inference_with_usage(
                llm_ctx, system_instruction=system_instruction
            )
            return response, token_usage
        res = await llm_service.run_inference(
            llm_ctx, system_instruction=system_instruction
        )
        if isinstance(res, tuple):
            return res[0], res[1] if len(res) > 1 else None
        return res, None

    async def _record_classifier_token_usage(
        self, used_llm: Any, token_usage: Any
    ) -> None:
        """Forward Layer 2 LLM token usage to pipeline_metrics_aggregator for cost calculation."""
        if token_usage is None:
            return
        aggregator = getattr(self, "_pipeline_metrics_aggregator", None) or getattr(
            self, "pipeline_metrics_aggregator", None
        )
        if aggregator is None or not hasattr(aggregator, "_handle_llm_usage_metrics"):
            return
        model_candidates = (
            getattr(getattr(used_llm, "_settings", None), "model", None),
            getattr(getattr(used_llm, "settings", None), "model", None),
            getattr(used_llm, "model_name", None),
            getattr(used_llm, "model", None),
            getattr(used_llm, "_model_name", None),
            getattr(used_llm, "_model", None),
        )
        model_name = next(
            (c for c in model_candidates if isinstance(c, str) and c),
            "unknown",
        )
        try:
            usage_data = LLMUsageMetricsData(
                processor="logical_completion:classifier",
                model=model_name,
                value=token_usage,
            )
            res = aggregator._handle_llm_usage_metrics(usage_data)
            if asyncio.iscoroutine(res):
                await res
        except Exception as metric_err:
            logger.warning(f"Failed to record logical completion LLM usage metrics: {metric_err}")

    async def _classify_logical_completion_with_llm(
        self, turns: list[dict[str, str]]
    ) -> tuple[bool, str]:
        """Classify whether the call naturally concluded before caller hangup."""
        formatted_lines = [
            f"{'AGENT' if t['role'] == 'assistant' else 'CALLER'}: {t['content']}"
            for t in turns
        ]
        user_prompt = "Final conversation turns:\n" + "\n".join(formatted_lines)
        logger.info(f"[Layer 2 DEBUG] run={self._workflow_run_id} prompt_turns:\n{user_prompt}")

        classification_ctx = LLMContext()
        classification_ctx.set_messages([{"role": "user", "content": user_prompt}])

        primary_llm = (
            getattr(self, "variable_extraction_llm", None)
            or getattr(self, "inference_llm", None)
            or getattr(self, "llm", None)
        )
        if primary_llm is None:
            return False, "no_llm_configured"

        used_llm = primary_llm
        raw_response: str | None = None
        token_usage: Any = None
        try:
            raw_response, token_usage = await self._run_out_of_band_llm(
                primary_llm, classification_ctx, self._LOGICAL_COMPLETION_SYSTEM_PROMPT
            )
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            fallback_llm = getattr(self, "inference_llm", None) or getattr(
                self, "llm", None
            )
            if fallback_llm is None or fallback_llm is primary_llm:
                raise
            logger.warning(
                f"Logical completion check failed on {primary_llm.__class__.__name__}: {exc}. "
                f"Falling back to {fallback_llm.__class__.__name__}."
            )
            used_llm = fallback_llm
            raw_response, token_usage = await self._run_out_of_band_llm(
                fallback_llm, classification_ctx, self._LOGICAL_COMPLETION_SYSTEM_PROMPT
            )

        await self._record_classifier_token_usage(used_llm, token_usage)

        if not raw_response or not isinstance(raw_response, str):
            raise ValueError("empty_llm_response")

        parsed = json.loads(raw_response.strip())
        if not isinstance(parsed, dict) or not isinstance(parsed.get("completed"), bool):
            raise ValueError("invalid_schema")

        reason_text = str(parsed.get("reason") or "").strip()[:120]
        return parsed["completed"], reason_text

    def _resolve_termination_reason(self, reason: str, is_db_voicemail: bool) -> str:
        """Map raw disconnect/end reason into a pure, deterministic termination_reason."""
        if is_db_voicemail or reason in ("voicemail", EndTaskReason.VOICEMAIL_DETECTED.value):
            return "voicemail"
        if reason == EndTaskReason.USER_HANGUP.value:
            return "customer_hung_up"
        if reason == EndTaskReason.USER_IDLE_MAX_DURATION_EXCEEDED.value:
            return "inactivity_timeout"
        if reason == EndTaskReason.CALL_DURATION_EXCEEDED.value:
            return "max_duration"
        if reason == "busy":
            return "busy"
        if reason == "no-answer":
            return "no_answer"
        if reason == EndTaskReason.CARRIER_LOOPBACK.value:
            return "carrier_loopback"
        if reason in (
            "failed",
            EndTaskReason.SYSTEM_CONNECT_ERROR.value,
            EndTaskReason.UNEXPECTED_ERROR.value,
            EndTaskReason.PIPELINE_ERROR.value,
        ):
            return "network_error"
        if reason in (
            EndTaskReason.END_CALL_TOOL_REASON.value,
            EndTaskReason.TRANSFER_CALL.value,
            "completed",
        ):
            return "agent_ended"
        return str(reason or "agent_ended")

    async def end_call_with_reason(
        self,
        reason: str,
        abort_immediately: bool = False,
    ):
        """
        Centralized method to end the call with disposition mapping
        """
        if self._call_disposed:
            logger.debug(f"Call already Disposed: {self._call_disposed}")
            return

        self._call_disposed = True
        self._bot_stopped_speaking_event.set()
        self._reset_end_call_interrupt_state(clear_pre_end=False)

        # Mute the pipeline
        self._mute_pipeline = True

        if reason not in (
            EndTaskReason.PIPELINE_ERROR.value,
            EndTaskReason.VOICEMAIL_DETECTED.value,
            EndTaskReason.CARRIER_LOOPBACK.value,
        ):
            # Flush in-flight + current-node extractions synchronously before ending
            try:
                await asyncio.wait_for(
                    self.perform_final_variable_extraction(),
                    timeout=5.0,
                )
            except (asyncio.TimeoutError, Exception) as exc:
                logger.warning(
                    f"Final variable extraction timed out or failed before hangup: {exc}"
                )

        frame_to_push = (
            CancelFrame(reason=reason) if abort_immediately else EndFrame(reason=reason)
        )

        # Record the call disposition: prefer one extracted from the conversation
        # or already written out-of-band by a telephony AMD webhook, otherwise
        # fall back to the disconnect reason.
        db_gathered: dict[str, Any] = {}
        if self._workflow_run_id:
            try:
                existing_run = await db_client.get_workflow_run_by_id(
                    self._workflow_run_id
                )
                if existing_run and isinstance(
                    getattr(existing_run, "gathered_context", None), dict
                ):
                    db_gathered = existing_run.gathered_context
            except Exception as exc:
                logger.warning(
                    f"Could not read latest gathered context before hangup: {exc}"
                )

        db_disposition = db_gathered.get("call_disposition", "")
        db_tags = list(db_gathered.get("call_tags", []) or [])
        db_answered_by = str(db_gathered.get("answered_by", "") or "")
        is_db_voicemail = (
            db_disposition in ("voicemail", EndTaskReason.VOICEMAIL_DETECTED.value)
            or "voicemail_detected" in db_tags
            or db_answered_by.startswith("machine_")
            or db_answered_by == "fax"
        )

        if reason == EndTaskReason.USER_HANGUP.value:
            self._gathered_context.setdefault("disconnect_reason", reason)

        termination_reason = self._resolve_termination_reason(reason, is_db_voicemail)
        self._gathered_context.setdefault("termination_reason", termination_reason)

        call_disposition = self._gathered_context.get("call_disposition", "")
        if not call_disposition:
            if is_db_voicemail:
                call_disposition = db_disposition or "voicemail"
            elif reason == EndTaskReason.USER_HANGUP.value:
                call_disposition = EndTaskReason.USER_HANGUP.value
            else:
                call_disposition = reason

        self._gathered_context["call_disposition"] = call_disposition
        self._gathered_context["mapped_call_disposition"] = (
            db_gathered.get("mapped_call_disposition") or call_disposition
            if is_db_voicemail and not self._gathered_context.get("mapped_call_disposition")
            else call_disposition
        )
        if reason == EndTaskReason.CARRIER_LOOPBACK.value:
            existing_engine_tags = list(self._gathered_context.get("call_tags", []) or [])
            if "carrier_loopback" not in existing_engine_tags:
                existing_engine_tags.append("carrier_loopback")
            self._gathered_context["call_tags"] = existing_engine_tags

        merged_tags = list(
            dict.fromkeys(
                [
                    *db_tags,
                    *(self._gathered_context.get("call_tags", []) or []),
                ]
            )
        )
        if call_disposition and call_disposition not in merged_tags:
            merged_tags.append(call_disposition)
        if merged_tags:
            self._gathered_context["call_tags"] = merged_tags

        # Hangup strategies run while serializing the terminal frame. Persist
        # the final extracted values first so external-PBX adapters can apply
        # workflow lead-field mappings before terminating the customer leg.
        try:
            await db_client.update_workflow_run(
                run_id=self._workflow_run_id,
                gathered_context=self._gathered_context,
            )
        except Exception as exc:
            # Call teardown must never be held hostage by an enrichment write.
            logger.warning(
                f"Could not persist final gathered context before hangup: {exc}"
            )

        logger.debug(
            f"Finishing run with reason: {reason}, disposition: {call_disposition} "
            f"queueing frame {frame_to_push}"
        )
        await self.task.queue_frame(frame_to_push)

    async def speak_and_wait_for_completion(
        self,
        text: str,
        *,
        timeout_secs: float | None = None,
        post_speech_drain_secs: float = 0.5,
    ) -> bool:
        """Queue a TTSSpeakFrame and wait for BotStoppedSpeakingFrame + brief RTP drain."""
        if not self.task or self._call_disposed or not text:
            return False

        self._bot_stopped_speaking_event.clear()
        await self.task.queue_frames([TTSSpeakFrame(text)])

        effective_timeout = (
            timeout_secs
            if timeout_secs is not None
            else max(6.0, min(20.0, len(text) * 0.12 + 4.0))
        )
        try:
            await asyncio.wait_for(
                self._bot_stopped_speaking_event.wait(),
                timeout=effective_timeout,
            )
            if post_speech_drain_secs > 0 and not self._call_disposed:
                await asyncio.sleep(post_speech_drain_secs)
            return True
        except asyncio.TimeoutError:
            return False

    _MAX_END_CALL_INTERRUPTS = 2
    _END_CALL_POST_TTS_GRACE_SECONDS = 0.8
    _END_CALL_SILENCE_FALLBACK_SECONDS = 12.0

    def _cancel_end_call_timers(self) -> None:
        """Cancel any active interruptible-EndCall timers."""
        for attr in ("_end_call_fallback_timer", "_end_call_post_tts_grace_task"):
            task = getattr(self, attr, None)
            if task and not task.done():
                task.cancel()
            setattr(self, attr, None)

    def _reset_end_call_interrupt_state(self, clear_pre_end: bool = False) -> None:
        """Reset interruptible EndCall flags and cancel pending hangup timers."""
        self._end_call_awaiting_tts_finish = False
        self._end_call_tts_started = False
        self._end_call_interrupted = False
        self._end_call_returning = False
        self._cancel_end_call_timers()
        if clear_pre_end:
            self._pre_end_node_id = None

    def _arm_interruptible_end_call(self) -> None:
        """Wait for closing TTS to finish uninterrupted before hanging up."""
        self._cancel_end_call_timers()
        self._end_call_awaiting_tts_finish = True
        self._end_call_tts_started = False
        self._end_call_interrupted = False
        self._end_call_returning = False
        self._end_call_fallback_timer = asyncio.create_task(
            self._end_call_silence_fallback()
        )

    async def _end_call_silence_fallback(self) -> None:
        """Safety net so an empty/silent EndCall response never leaves a call open."""
        try:
            await asyncio.sleep(self._END_CALL_SILENCE_FALLBACK_SECONDS)
            if (
                not self._call_disposed
                and self._current_node
                and self._current_node.is_end
                and self._end_call_awaiting_tts_finish
                and not self._bot_is_speaking
                and not self._end_call_interrupted
                and not self._end_call_returning
            ):
                self._end_call_awaiting_tts_finish = False
                await self.end_call_with_reason(EndTaskReason.USER_QUALIFIED.value)
        except asyncio.CancelledError:
            return

    async def _end_call_post_tts_grace(self) -> None:
        """Wait briefly after BotStoppedSpeakingFrame so MinWords/ProvisionalVAD tail turns win."""
        try:
            await asyncio.sleep(self._END_CALL_POST_TTS_GRACE_SECONDS)
            if (
                not self._call_disposed
                and self._current_node
                and self._current_node.is_end
                and self._end_call_awaiting_tts_finish
                and not self._end_call_interrupted
                and not self._end_call_returning
            ):
                self._end_call_awaiting_tts_finish = False
                await self.end_call_with_reason(EndTaskReason.USER_QUALIFIED.value)
        except asyncio.CancelledError:
            return

    async def handle_user_turn_started_on_end_call(self) -> None:
        """Cancel pending EndCall teardown and return to previous node on confirmed user turn."""
        if self._call_disposed or not (self._current_node and self._current_node.is_end):
            return
        if not self._end_call_awaiting_tts_finish or self._end_call_returning:
            return
        if self._queued_speech_mute_state != "idle":
            return

        self._end_call_returning = True
        self._end_call_interrupted = True
        self._end_call_awaiting_tts_finish = False
        self._end_call_interrupt_count += 1
        self._cancel_end_call_timers()

        target_node_id = self._pre_end_node_id
        if target_node_id and target_node_id in self.workflow.nodes:
            logger.info(
                f"Interruptible EndCall interrupted (#{self._end_call_interrupt_count}); "
                f"returning to previous node '{target_node_id}'"
            )
            await self.set_node(target_node_id)

    async def should_mute_user(self, frame: "Frame") -> bool:
        """
        Callback for CallbackUserMuteStrategy to determine if the user should be muted.

        This method tracks bot speaking state from frames and mutes the user when:
        - The pipeline is being shut down (_mute_pipeline is True), OR
        - The bot is speaking AND the current node has allow_interrupt=False

        Returns:
            True if the user should be muted, False otherwise.
        """
        # Track bot speaking state from frames
        if isinstance(frame, BotStartedSpeakingFrame):
            self._bot_is_speaking = True
            if self._queued_speech_mute_state == "waiting":
                self._queued_speech_mute_state = "playing"
            elif (
                self._current_node
                and self._current_node.is_end
                and self._end_call_awaiting_tts_finish
            ):
                if (
                    self._end_call_post_tts_grace_task
                    and not self._end_call_post_tts_grace_task.done()
                ):
                    self._end_call_post_tts_grace_task.cancel()
                    self._end_call_post_tts_grace_task = None
                self._end_call_tts_started = True
                self._end_call_interrupted = False
        elif isinstance(frame, BotStoppedSpeakingFrame):
            self._bot_is_speaking = False
            self._bot_stopped_speaking_event.set()
            was_queued_speech = self._queued_speech_mute_state != "idle"
            self._queued_speech_mute_state = "idle"
            if (
                not was_queued_speech
                and not self._call_disposed
                and self._current_node
                and self._current_node.is_end
                and self._end_call_awaiting_tts_finish
                and self._end_call_tts_started
                and not self._end_call_interrupted
                and not self._end_call_returning
            ):
                if (
                    self._end_call_fallback_timer
                    and not self._end_call_fallback_timer.done()
                ):
                    self._end_call_fallback_timer.cancel()
                    self._end_call_fallback_timer = None
                if (
                    not self._end_call_post_tts_grace_task
                    or self._end_call_post_tts_grace_task.done()
                ):
                    self._end_call_post_tts_grace_task = asyncio.create_task(
                        self._end_call_post_tts_grace()
                    )

        # Always mute if pipeline is shutting down
        if self._mute_pipeline:
            return True

        # Mute while queued speech (transition/tool message) is pending or playing
        if self._queued_speech_mute_state != "idle":
            return True

        # Mute if bot is speaking and current node doesn't allow interruption
        if self._bot_is_speaking and self._current_node:
            if not self._current_node.allow_interrupt or (
                self._current_node.is_end
                and self._end_call_interrupt_count >= self._MAX_END_CALL_INTERRUPTS
            ):
                return True

        return False

    def create_user_idle_handler(self):
        """
        Returns a UserIdleHandler that manages user-idle timeouts with state.
        The handler tracks retry count and handles escalating prompts.
        """
        self._user_idle_handler = engine_callbacks.create_user_idle_handler(self)
        return self._user_idle_handler

    def create_max_duration_callback(self):
        """
        This callback is called when the call duration exceeds the max duration.
        We use this to send the EndTaskFrame.
        """
        return engine_callbacks.create_max_duration_callback(self)

    def create_generation_started_callback(self):
        """
        This callback is called when a new generation starts.
        This is used to reset the flags that control the flow of the engine.
        """
        return engine_callbacks.create_generation_started_callback(self)

    def create_aggregation_correction_callback(self) -> Callable[[str], str]:
        """Create a callback that corrects corrupted aggregation using reference text."""
        return engine_callbacks.create_aggregation_correction_callback(self)

    def set_context(self, context: LLMContext) -> None:
        """Set the LLM context.

        This allows setting the context after the engine has been created,
        which is useful when the context needs to be created after the engine.
        """
        self.context = context

    def set_task(self, task: PipelineWorker) -> None:
        """Set the pipeline task.

        This allows setting the task after the engine has been created,
        which is useful when the task needs to be created after the engine.
        """
        self.task = task

    def set_audio_config(self, audio_config) -> None:
        """Set the audio configuration for the pipeline."""
        self._audio_config = audio_config

    def set_user_aggregator(self, user_aggregator) -> None:
        """Set the user context aggregator.

        Stored so tools (e.g. wait_for_user) can subscribe to transcript
        events such as ``on_user_turn_message_added`` even while user frames
        are muted by the FunctionCallUserMuteStrategy.
        """
        self._user_aggregator = user_aggregator

    @property
    def user_aggregator(self):
        """Return the user context aggregator, or None if not yet set."""
        return self._user_aggregator

    def set_pipeline_metrics_aggregator(self, pipeline_metrics_aggregator) -> None:
        """Set the pipeline metrics aggregator for usage and telemetry recording."""
        self._pipeline_metrics_aggregator = pipeline_metrics_aggregator

    @property
    def pipeline_metrics_aggregator(self):
        """Return the pipeline metrics aggregator, or None if not set."""
        return self._pipeline_metrics_aggregator

    def set_transport_output(self, transport_output) -> None:
        """Set the transport output processor for direct audio playback.

        Audio queued here bypasses STT and the rest of the pipeline,
        going straight to the caller.
        """
        self._transport_output = transport_output

    def set_fetch_recording_audio(self, fetch_fn) -> None:
        """Set the recording audio fetcher callback."""
        self._fetch_recording_audio = fetch_fn

    def set_mute_pipeline(self, mute: bool) -> None:
        """Set the pipeline mute state.

        This controls whether user input should be muted via the CallbackUserMuteStrategy.
        When muted, the user's audio input will be blocked.

        Args:
            mute: True to mute user input, False to allow input
        """
        logger.debug(f"Setting pipeline mute state to: {mute}")
        self._mute_pipeline = mute

    async def handle_llm_text_frame(self, text: str):
        """Accumulate LLM text frames to build reference text."""
        self._current_llm_generation_reference_text += text

    def is_call_disposed(self):
        """Check whether a call has been disposed by the engine"""
        return self._call_disposed

    async def get_gathered_context(self) -> dict:
        """Get the gathered context including extracted variables."""
        return self._gathered_context.copy()

    async def _open_mcp_sessions(self) -> None:
        """Connect every MCP-category tool referenced by any workflow node.
        Failures degrade (session marked unavailable); never raises."""
        from api.services.workflow.tools.mcp_tool import (
            McpDefinitionError,
            validate_mcp_definition,
        )

        try:
            tool_uuids: set[str] = set()
            for node in self.workflow.nodes.values():
                for tu in getattr(node, "tool_uuids", None) or []:
                    tool_uuids.add(tu)
            if not tool_uuids:
                return

            organization_id = await self._get_organization_id()
            if not organization_id:
                logger.warning("Cannot open MCP sessions: organization_id missing")
                return

            tools = await db_client.get_tools_by_uuids(
                list(tool_uuids), organization_id
            )
            for tool in tools:
                if tool.category != ToolCategory.MCP.value:
                    continue
                try:
                    cfg = validate_mcp_definition(tool.definition)
                except McpDefinitionError as e:
                    logger.warning(
                        f"Skipping MCP tool '{tool.name}' ({tool.tool_uuid}): "
                        f"invalid definition: {e}"
                    )
                    continue

                credential = None
                if cfg["credential_uuid"]:
                    try:
                        credential = await db_client.get_credential_by_uuid(
                            cfg["credential_uuid"], organization_id
                        )
                    except Exception as e:
                        logger.warning(
                            f"MCP tool '{tool.name}': credential fetch failed: {e}"
                        )
                        continue

                session = McpToolSession(
                    tool_uuid=tool.tool_uuid,
                    tool_name=tool.name,
                    url=cfg["url"],
                    credential=credential,
                    tools_filter=cfg["tools_filter"],
                    timeout_secs=cfg["timeout_secs"],
                    sse_read_timeout_secs=cfg["sse_read_timeout_secs"],
                )
                await session.start()
                self._mcp_sessions[tool.tool_uuid] = session
        except Exception as e:
            logger.warning(
                f"Failed to open MCP sessions; call proceeds without MCP tools: {e}",
                exc_info=True,
            )

    async def close_mcp_sessions(self) -> None:
        """Close all open MCP tool sessions.

        Must run in the same task that ran initialize() (which opened the
        sessions via _open_mcp_sessions). The MCP client's underlying anyio
        cancel scopes are task-affine — they must be exited from the task that
        entered them — so this is invoked from _run_pipeline's finally, not
        from cleanup() (which runs in a pipecat event-handler task).
        """
        for tool_uuid, session in list(self._mcp_sessions.items()):
            try:
                await session.close()
            except Exception as e:
                logger.warning(f"Error closing MCP session {tool_uuid}: {e}")
        self._mcp_sessions = {}

    async def await_pending_context_summarization(self, timeout: float = 10.0) -> None:
        """Wait for background context summarization to finish before persisting state."""
        if self._context_summarization_manager:
            await self._context_summarization_manager.await_pending(timeout=timeout)

    async def cleanup(self):
        """Clean up engine resources on disconnect.

        MCP tool sessions are intentionally NOT closed here — see
        close_mcp_sessions(). This method runs in a pipecat event-handler task
        (on_pipeline_finished), a different task than the one that opened the
        MCP sessions; closing them here raises "Attempted to exit cancel scope
        in a different task than it was entered in".
        """
        # Cancel any pending timeout tasks
        if (
            self._user_response_timeout_task
            and not self._user_response_timeout_task.done()
        ):
            self._user_response_timeout_task.cancel()

        if self._dtmf_subscription_task:
            self._dtmf_subscription_task.cancel()
            
        if self._dtmf_timer_task:
            self._dtmf_timer_task.cancel()

        if self._user_idle_handler:
            self._user_idle_handler.cleanup()

        # Cancel any in-flight background summarization.
        if self._context_summarization_manager:
            await self._context_summarization_manager.cleanup()
