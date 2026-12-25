from unittest.mock import AsyncMock, MagicMock

import pytest
from pydantic import ValidationError

from api.schemas.workflow_configurations import (
    DEFAULT_TURN_SILENCE_TIMEOUT_SECS,
    MAX_TURN_SILENCE_TIMEOUT_SECS,
    MAX_USER_TURN_STOP_TIMEOUT,
    MIN_TURN_SILENCE_TIMEOUT_SECS,
)
from api.services.workflow.dto import (
    AgentNodeData,
    EdgeDataDTO,
    EndCallNodeData,
    GlobalNodeData,
    Position,
    ReactFlowDTO,
    RFEdgeDTO,
    RFNodeDTO,
    StartCallNodeData,
)
from api.services.workflow.node_specs import get_spec
from api.services.workflow.pipecat_engine import PipecatEngine
from api.services.workflow.workflow_graph import WorkflowGraph
from pipecat.audio.turn.smart_turn.base_smart_turn import SmartTurnParams
from pipecat.audio.turn.smart_turn.local_smart_turn_v3 import LocalSmartTurnAnalyzerV3
from pipecat.processors.aggregators.llm_context import LLMContext
from pipecat.processors.aggregators.llm_response_universal import (
    LLMContextAggregatorPair,
    LLMUserAggregatorParams,
)
from pipecat.turns.user_start import VADUserTurnStartStrategy
from pipecat.turns.user_stop import (
    ExternalUserTurnStopStrategy,
    SpeechTimeoutUserTurnStopStrategy,
    TurnAnalyzerUserTurnStopStrategy,
)
from pipecat.turns.user_turn_strategies import UserTurnStrategies


def _build_workflow(
    start_timeout: float | None = 0.4,
    agent_timeout: float | None = 2.5,
    end_timeout: float | None = None,
) -> WorkflowGraph:
    dto = ReactFlowDTO(
        nodes=[
            RFNodeDTO(
                id="start",
                type="startCall",
                position=Position(x=0, y=0),
                data=StartCallNodeData(
                    name="Start",
                    prompt="Greet caller",
                    turn_silence_timeout_secs=start_timeout,
                ),
            ),
            RFNodeDTO(
                id="main",
                type="agentNode",
                position=Position(x=200, y=0),
                data=AgentNodeData(
                    name="Collect Info",
                    prompt="Collect caller info",
                    turn_silence_timeout_secs=agent_timeout,
                ),
            ),
            RFNodeDTO(
                id="end",
                type="endCall",
                position=Position(x=400, y=0),
                data=EndCallNodeData(
                    name="End",
                    prompt="Say goodbye",
                    turn_silence_timeout_secs=end_timeout,
                ),
            ),
        ],
        edges=[
            RFEdgeDTO(
                id="e1",
                source="start",
                target="main",
                data=EdgeDataDTO(label="next", condition="proceed"),
            ),
            RFEdgeDTO(
                id="e2",
                source="main",
                target="end",
                data=EdgeDataDTO(label="done", condition="finish"),
            ),
        ],
    )
    return WorkflowGraph(dto)


def test_dto_turn_silence_timeout_validation_and_spec():
    assert StartCallNodeData(name="S", prompt="hi").turn_silence_timeout_secs is None
    assert StartCallNodeData(name="S", prompt="hi", turn_silence_timeout_secs="").turn_silence_timeout_secs is None
    assert AgentNodeData(name="A", prompt="hi", turn_silence_timeout_secs=MIN_TURN_SILENCE_TIMEOUT_SECS).turn_silence_timeout_secs == MIN_TURN_SILENCE_TIMEOUT_SECS
    assert EndCallNodeData(name="E", prompt="bye", turn_silence_timeout_secs=MAX_TURN_SILENCE_TIMEOUT_SECS).turn_silence_timeout_secs == MAX_TURN_SILENCE_TIMEOUT_SECS

    with pytest.raises(ValidationError):
        AgentNodeData(name="A", prompt="hi", turn_silence_timeout_secs=MIN_TURN_SILENCE_TIMEOUT_SECS - 0.1)

    with pytest.raises(ValidationError):
        AgentNodeData(name="A", prompt="hi", turn_silence_timeout_secs=MAX_TURN_SILENCE_TIMEOUT_SECS + 0.5)

    global_spec = get_spec("globalNode")
    assert all(p.name != "turn_silence_timeout_secs" for p in global_spec.properties)
    assert GlobalNodeData(name="G", prompt="global").turn_silence_timeout_secs is None

    for name in ("startCall", "agentNode", "endCall"):
        spec = get_spec(name)
        prop = next(p for p in spec.properties if p.name == "turn_silence_timeout_secs")
        assert prop.min_value == MIN_TURN_SILENCE_TIMEOUT_SECS
        assert prop.max_value == MAX_TURN_SILENCE_TIMEOUT_SECS
        assert prop.required is False


def test_speech_timeout_strategy_and_controller_setters():
    strat = SpeechTimeoutUserTurnStopStrategy(user_speech_timeout=0.75)
    assert strat.user_speech_timeout == 0.75
    strat.user_speech_timeout = 1.4
    assert strat.user_speech_timeout == 1.4
    strat.user_speech_timeout = -1.0
    assert strat.user_speech_timeout == 0.0

    context = LLMContext()
    pair = LLMContextAggregatorPair(
        context,
        user_params=LLMUserAggregatorParams(
            user_turn_strategies=UserTurnStrategies(
                start=[VADUserTurnStartStrategy()],
                stop=[strat],
            ),
            user_turn_stop_timeout=2.0,
        ),
    )
    controller = pair.user().user_turn_controller
    assert controller.user_turn_stop_timeout == 2.0
    controller.user_turn_stop_timeout = 3.3
    assert controller.user_turn_stop_timeout == 3.3


def _make_mock_llm() -> MagicMock:
    llm = MagicMock()
    llm._update_settings = AsyncMock()
    llm.push_frame = AsyncMock()
    return llm


@pytest.mark.asyncio
async def test_pipecat_engine_per_node_silence_timeout_updates_strategies():
    workflow = _build_workflow(start_timeout=0.4, agent_timeout=2.5, end_timeout=None)
    assert workflow.nodes["start"].turn_silence_timeout_secs == 0.4
    assert workflow.nodes["main"].turn_silence_timeout_secs == 2.5
    assert workflow.nodes["end"].turn_silence_timeout_secs is None

    turn_analyzer_stop = TurnAnalyzerUserTurnStopStrategy(
        turn_analyzer=LocalSmartTurnAnalyzerV3(params=SmartTurnParams(stop_secs=2.0)),
        user_speech_timeout=DEFAULT_TURN_SILENCE_TIMEOUT_SECS,
    )
    fallback_stop = SpeechTimeoutUserTurnStopStrategy(user_speech_timeout=2.5)
    pair = LLMContextAggregatorPair(
        LLMContext(),
        user_params=LLMUserAggregatorParams(
            user_turn_strategies=UserTurnStrategies(
                start=[VADUserTurnStartStrategy()],
                stop=[turn_analyzer_stop, fallback_stop],
            ),
            user_turn_stop_timeout=2.0,
        ),
    )
    base_user_turn_stop_timeout = 2.0
    smart_turn_stop_secs = 2.0

    def apply_timeout(target_silence_secs: float) -> None:
        controller = pair.user().user_turn_controller
        stops = controller.user_turn_strategies.stop or []
        has_analyzer = any(isinstance(s, TurnAnalyzerUserTurnStopStrategy) for s in stops)
        for s in stops:
            if isinstance(s, TurnAnalyzerUserTurnStopStrategy):
                s.user_speech_timeout = target_silence_secs
            elif isinstance(s, SpeechTimeoutUserTurnStopStrategy):
                s.user_speech_timeout = (
                    max(target_silence_secs + 0.6, smart_turn_stop_secs + 0.5)
                    if has_analyzer
                    else target_silence_secs
                )
        controller.user_turn_stop_timeout = min(
            MAX_USER_TURN_STOP_TIMEOUT,
            max(base_user_turn_stop_timeout, target_silence_secs + 0.8),
        )

    engine = PipecatEngine(
        llm=_make_mock_llm(),
        workflow=workflow,
        call_context_vars={},
        base_turn_silence_timeout_secs=0.75,
        silence_timeout_callback=apply_timeout,
    )
    engine.context = pair.user()._context

    # 1. Start node -> 0.4s
    await engine.set_node("start", emit_transition_event=False)
    assert turn_analyzer_stop.user_speech_timeout == 0.4
    assert fallback_stop.user_speech_timeout == 2.5
    assert pair.user().user_turn_controller.user_turn_stop_timeout == 2.0

    # 2. Main node -> 2.5s (raises fallback & watchdog cleanly)
    await engine.set_node("main", emit_transition_event=False)
    assert turn_analyzer_stop.user_speech_timeout == 2.5
    assert fallback_stop.user_speech_timeout == 3.1
    assert pair.user().user_turn_controller.user_turn_stop_timeout == 3.3

    # 3. End node (None) -> reverts to workflow default (0.75s) and restores watchdog (2.0s)
    await engine.set_node("end", emit_transition_event=False)
    assert turn_analyzer_stop.user_speech_timeout == 0.75
    assert fallback_stop.user_speech_timeout == 2.5
    assert pair.user().user_turn_controller.user_turn_stop_timeout == 2.0


@pytest.mark.asyncio
async def test_standard_tier_floor_and_external_strategy_noop():
    workflow = _build_workflow(start_timeout=0.4, agent_timeout=1.6, end_timeout=None)
    recorded: list[float] = []

    engine_standard = PipecatEngine(
        llm=_make_mock_llm(),
        workflow=workflow,
        call_context_vars={},
        base_turn_silence_timeout_secs=1.2,
        stack_tier="standard",
        silence_timeout_callback=recorded.append,
    )
    engine_standard.context = LLMContext()

    await engine_standard.set_node("start", emit_transition_event=False)
    await engine_standard.set_node("main", emit_transition_event=False)
    await engine_standard.set_node("end", emit_transition_event=False)
    assert recorded == [1.2, 1.6, 1.2]

    # ExternalUserTurnStopStrategy should not error
    ext_stop = ExternalUserTurnStopStrategy()
    assert not hasattr(ext_stop, "user_speech_timeout")
