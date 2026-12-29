import time
import pytest
from unittest.mock import AsyncMock, MagicMock

from api.services.pipecat.dynamic_noise_floor import (
    DynamicNoiseFloorConfig,
    DynamicNoiseFloorTracker,
)


def test_backward_compatibility_disabled():
    """When dynamic_noise_floor is disabled, threshold must strictly equal static_threshold."""
    config = DynamicNoiseFloorConfig(enabled=False, static_threshold=0.35)
    tracker = DynamicNoiseFloorTracker(config)

    for vol in [0.05, 0.20, 0.50, 0.70, 0.10]:
        threshold = tracker.update_and_get_threshold(
            smoothed_volume=vol,
            confidence=0.0,
            vad_state_quiet=True,
        )
        assert threshold == 0.35
        assert tracker.current_threshold == 0.35


def test_monologue_freeze():
    """Continuous speech must NOT cause the noise floor to creep upward."""
    config = DynamicNoiseFloorConfig(
        enabled=True,
        static_threshold=0.35,
        min_bound=0.15,
        max_bound=0.55,
        margin=0.15,
    )
    tracker = DynamicNoiseFloorTracker(config)

    # Fast warm-up with low room noise
    for _ in range(10):
        tracker.update_and_get_threshold(
            smoothed_volume=0.08,
            confidence=0.0,
            vad_state_quiet=True,
        )

    baseline_before_speech = tracker.current_noise_floor

    # Simulate 1,000 frames (~32 seconds) of high-energy caller monologue
    for _ in range(1000):
        threshold = tracker.update_and_get_threshold(
            smoothed_volume=0.45,
            confidence=0.85,  # Clear speech confidence
            vad_state_quiet=False,  # VAD is in STARTING / SPEAKING
        )
        assert threshold > 0.15

    baseline_after_speech = tracker.current_noise_floor
    # The baseline must remain completely frozen during caller speech
    assert abs(baseline_after_speech - baseline_before_speech) < 0.005


def test_fast_decay_on_silence():
    """When a loud room becomes quiet, the floor should adapt downward quickly."""
    config = DynamicNoiseFloorConfig(
        enabled=True,
        min_bound=0.15,
        max_bound=0.55,
        margin=0.15,
        alpha_down=0.05,
    )
    tracker = DynamicNoiseFloorTracker(config)
    tracker._warmup_frames_remaining = 0
    tracker._noise_floor = 0.40  # Start with loud noise

    # Feed 20 frames (~640ms) of quiet audio
    for _ in range(20):
        tracker.update_and_get_threshold(
            smoothed_volume=0.05,
            confidence=0.0,
            vad_state_quiet=True,
        )

    # With alpha_down=0.05, 0.40 decays to < 0.18 within 20 frames
    assert tracker.current_noise_floor < 0.20


def test_slow_attack_on_spikes():
    """A transient loud spike (cough / door slam) must not ratchet the baseline up."""
    config = DynamicNoiseFloorConfig(
        enabled=True,
        min_bound=0.15,
        max_bound=0.55,
        margin=0.15,
        alpha_up=0.003,
    )
    tracker = DynamicNoiseFloorTracker(config)
    tracker._warmup_frames_remaining = 0
    tracker._noise_floor = 0.10

    # 5 frames of a 150ms loud non-speech impulse (e.g. cough or bang at 0.75)
    for _ in range(5):
        tracker.update_and_get_threshold(
            smoothed_volume=0.75,
            confidence=0.10,  # Below 0.20 confidence
            vad_state_quiet=True,
        )

    # 5 * (0.003 * 0.75) ≈ 0.011 shift
    assert tracker.current_noise_floor - 0.10 < 0.015


def test_hard_clamps():
    """Threshold must remain strictly within [min_bound, max_bound]."""
    config = DynamicNoiseFloorConfig(
        enabled=True,
        min_bound=0.15,
        max_bound=0.55,
        margin=0.15,
    )
    tracker = DynamicNoiseFloorTracker(config)
    tracker._warmup_frames_remaining = 0

    # Extreme low volume
    tracker._noise_floor = 0.00
    assert tracker._calculate_clamped_threshold() == 0.15

    # Extreme high volume
    tracker._noise_floor = 0.90
    assert tracker._calculate_clamped_threshold() == 0.55


def test_bot_speaking_freeze():
    """Noise floor must NOT update while the bot is outputting speech."""
    config = DynamicNoiseFloorConfig(enabled=True)
    tracker = DynamicNoiseFloorTracker(config)
    tracker._warmup_frames_remaining = 0
    tracker._noise_floor = 0.10

    tracker.set_bot_speaking(True)

    # Audio arriving while bot speaks
    for _ in range(20):
        tracker.update_and_get_threshold(
            smoothed_volume=0.40,
            confidence=0.05,
            vad_state_quiet=True,
        )

    assert tracker.current_noise_floor == 0.10


def test_bot_tail_hold():
    """After bot stops speaking, updates must stay frozen during egress buffer drain tail."""
    config = DynamicNoiseFloorConfig(enabled=True, bot_tail_hold_secs=0.25)
    tracker = DynamicNoiseFloorTracker(config)
    tracker._warmup_frames_remaining = 0
    tracker._noise_floor = 0.10

    tracker.set_bot_speaking(False)  # Arms bot_tail_until for 250ms

    # Immediate frame arriving during tail hold
    tracker.update_and_get_threshold(
        smoothed_volume=0.25,
        confidence=0.05,
        vad_state_quiet=True,
    )
    assert tracker.current_noise_floor == 0.10

    # Fast forward past tail hold
    now = time.monotonic()
    tracker._bot_tail_until = now - 1.0
    tracker._last_frame_time = now - 0.02

    tracker.update_and_get_threshold(
        smoothed_volume=0.25,
        confidence=0.05,
        vad_state_quiet=True,
    )
    assert tracker.current_noise_floor > 0.10


def test_inband_dtmf_freeze():
    """Pure sinusoidal tones (DTMF key presses) must freeze baseline adaptation."""
    config = DynamicNoiseFloorConfig(enabled=True)
    tracker = DynamicNoiseFloorTracker(config)
    tracker._warmup_frames_remaining = 0
    tracker._noise_floor = 0.10

    # High volume (0.45) with pure sinusoidal tone (confidence < 0.08)
    for _ in range(10):
        tracker.update_and_get_threshold(
            smoothed_volume=0.45,
            confidence=0.03,
            vad_state_quiet=True,
        )

    assert tracker.current_noise_floor == 0.10


def test_margin_compression():
    """In loud ambient noise (> 0.25), margin must compress to maintain caller comfort."""
    config = DynamicNoiseFloorConfig(
        enabled=True,
        margin=0.15,
        min_bound=0.15,
        max_bound=0.55,
    )
    tracker = DynamicNoiseFloorTracker(config)

    # In quiet noise (0.10), full margin (0.15) applies -> 0.25
    tracker._noise_floor = 0.10
    assert tracker._calculate_clamped_threshold() == pytest.approx(0.25, 0.01)

    # In heavy noise (0.40), compression = 0.25 * (0.40 - 0.25) = 0.0375
    # Effective margin = 0.15 - 0.0375 = 0.1125 -> threshold = 0.40 + 0.1125 = 0.5125
    tracker._noise_floor = 0.40
    assert tracker._calculate_clamped_threshold() == pytest.approx(0.5125, 0.01)


@pytest.mark.asyncio
async def test_observer_lifecycle_attachment():
    """Lifecycle events from TurnTrackingObserver must update tracker state cleanly."""
    config = DynamicNoiseFloorConfig(enabled=True)
    tracker = DynamicNoiseFloorTracker(config)

    # Mock observer with event_handler decorator
    handlers = {}

    class MockObserver:
        def event_handler(self, event_name):
            def decorator(fn):
                handlers[event_name] = fn
                return fn
            return decorator

    mock_obs = MockObserver()
    tracker.attach_turn_tracking_observer(mock_obs)

    assert "on_bot_started_speaking" in handlers
    assert "on_bot_stopped_speaking" in handlers
    assert "on_turn_started" in handlers
    assert "on_turn_ended" in handlers

    # Test bot speaking events
    await handlers["on_bot_started_speaking"](mock_obs, 1, None)
    assert tracker._bot_speaking is True

    await handlers["on_bot_stopped_speaking"](mock_obs, 1, None)
    assert tracker._bot_speaking is False
    assert tracker._bot_tail_until > time.monotonic()

    # Test turn events
    await handlers["on_turn_started"](mock_obs, 2)
    assert tracker._user_turn_active is True

    await handlers["on_turn_ended"](mock_obs, 2, 1.5, False)
    assert tracker._user_turn_active is False


def test_numpy_array_and_tensor_inputs():
    """Verify tracker accepts numpy ndarrays and scalars without formatting exceptions."""
    import numpy as np

    config = DynamicNoiseFloorConfig(enabled=True)
    tracker = DynamicNoiseFloorTracker(config)

    # Inputs coming directly from ONNX / Pipecat models as numpy arrays
    vol_arr = np.array([0.72], dtype=np.float32)
    conf_arr = np.array([0.88], dtype=np.float32)

    # Should execute and format logs cleanly without TypeError
    thresh = tracker.update_and_get_threshold(
        smoothed_volume=vol_arr,
        confidence=conf_arr,
        vad_state_quiet=False,
    )
    assert thresh > 0.0

    # 0-D array input
    thresh_0d = tracker.update_and_get_threshold(
        smoothed_volume=np.float32(0.20),
        confidence=np.array(0.05),
        vad_state_quiet=True,
    )
    assert thresh_0d > 0.0


def test_asymmetric_vad_disabled_zero_regression():
    """When asymmetric_enabled is False, get_effective_parameters returns exact base params."""
    config = DynamicNoiseFloorConfig(
        enabled=False,
        static_threshold=0.35,
        static_confidence=0.70,
        normal_start_secs=0.20,
        asymmetric_enabled=False,
    )
    tracker = DynamicNoiseFloorTracker(config)
    tracker.set_bot_speaking(True)

    vol, start_secs, conf = tracker.get_effective_parameters(
        smoothed_volume=0.20,
        confidence=0.60,
        vad_state_quiet=True,
    )
    assert vol == pytest.approx(0.35)
    assert start_secs == pytest.approx(0.20)
    assert conf == pytest.approx(0.70)


def test_asymmetric_vad_silent_vs_speaking_and_clamps():
    """Asymmetric VAD boosts volume, duration, and confidence while bot speaks, obeying safety clamps."""
    config = DynamicNoiseFloorConfig(
        enabled=True,
        static_threshold=0.35,
        static_confidence=0.65,
        normal_start_secs=0.20,
        margin=0.15,
        min_bound=0.15,
        max_bound=0.55,
        asymmetric_enabled=True,
        speaking_volume_boost=0.15,
        speaking_start_secs=0.28,
        speaking_confidence_boost=0.12,
        max_confidence_clamp=0.90,
        min_confidence_clamp=0.55,
    )
    tracker = DynamicNoiseFloorTracker(config)
    tracker._warmup_frames_remaining = 0
    tracker._noise_floor = 0.10

    # 1. Bot silent -> sensitive volume (0.25), normal start_secs (0.20), normal conf (0.65)
    vol_s, start_s, conf_s = tracker.get_effective_parameters(
        smoothed_volume=0.10,
        confidence=0.05,
        vad_state_quiet=True,
        vad_state_speaking=False,
    )
    assert vol_s == pytest.approx(0.25, 0.01)
    assert start_s == pytest.approx(0.20)
    assert conf_s == pytest.approx(0.65, 0.01)

    # 2. Bot speaking -> boosted volume (0.40), speaking start_secs (0.28), boosted conf (0.77)
    tracker.set_bot_speaking(True)
    vol_b, start_b, conf_b = tracker.get_effective_parameters(
        smoothed_volume=0.25,
        confidence=0.50,
        vad_state_quiet=True,
        vad_state_speaking=False,
    )
    assert vol_b == pytest.approx(0.40, 0.01)
    assert start_b == pytest.approx(0.28)
    assert conf_b == pytest.approx(0.77, 0.01)

    # 2b. If normal_start_secs > speaking_start_secs, bot-speaking onset never drops below normal_start_secs
    tracker.config.normal_start_secs = 0.35
    _, start_b_clamped, _ = tracker.get_effective_parameters(
        smoothed_volume=0.25,
        confidence=0.50,
        vad_state_quiet=True,
        vad_state_speaking=False,
    )
    assert start_b_clamped == pytest.approx(0.35)
    tracker.config.normal_start_secs = 0.20

    # 3. Post-barge-in active speech (vad_state_speaking=True) bypasses speaking gate during tail hold
    tracker.set_bot_speaking(False)
    vol_mid, start_mid, conf_mid = tracker.get_effective_parameters(
        smoothed_volume=0.22,
        confidence=0.68,
        vad_state_quiet=False,
        vad_state_speaking=True,
    )
    assert vol_mid == pytest.approx(0.25, 0.01)
    assert start_mid == pytest.approx(0.20)
    assert conf_mid == pytest.approx(0.65, 0.01)

    # 4. Immediately on set_bot_speaking(False), asymmetric boosts drop back to silent parameters
    #    while update_and_get_threshold() still freezes noise-floor adaptation during _bot_tail_until.
    vol_tail, start_tail, conf_tail = tracker.get_effective_parameters(
        smoothed_volume=0.22,
        confidence=0.68,
        vad_state_quiet=True,
        vad_state_speaking=False,
    )
    assert vol_tail == pytest.approx(0.25, 0.01)
    assert start_tail == pytest.approx(0.20)
    assert conf_tail == pytest.approx(0.65, 0.01)

    # 5. Past tail hold -> still silent parameters and noise floor resumes adapting
    tracker._bot_tail_until = time.monotonic() - 1.0
    tracker._last_frame_time = time.monotonic() - 0.02
    vol_post, start_post, conf_post = tracker.get_effective_parameters(
        smoothed_volume=0.10,
        confidence=0.05,
        vad_state_quiet=True,
        vad_state_speaking=False,
    )
    assert start_post == pytest.approx(0.20)
    assert conf_post == pytest.approx(0.65, 0.01)


def test_asymmetric_vad_manual_high_thresholds_preserved():
    """Manual high vad_confidence (0.85) and vad_min_volume (0.65) must never be downgraded."""
    config = DynamicNoiseFloorConfig(
        enabled=False,
        static_threshold=0.65,
        static_confidence=0.85,
        normal_start_secs=0.20,
        max_bound=0.55,
        asymmetric_enabled=True,
        speaking_volume_boost=0.15,
        speaking_start_secs=0.28,
        speaking_confidence_boost=0.12,
        max_confidence_clamp=0.90,
    )
    tracker = DynamicNoiseFloorTracker(config)

    # Silent turn preserves 0.85 confidence and 0.65 volume (E17, E20)
    vol_s, _, conf_s = tracker.get_effective_parameters(0.20, 0.50, True, False)
    assert vol_s == pytest.approx(0.65)
    assert conf_s == pytest.approx(0.85)

    # Speaking turn caps confidence cleanly at max_confidence_clamp (0.90) and keeps vol >= 0.65
    tracker.set_bot_speaking(True)
    vol_b, _, conf_b = tracker.get_effective_parameters(0.20, 0.50, True, False)
    assert vol_b >= 0.65
    assert conf_b == pytest.approx(0.90)


def test_vad_analyzer_asymmetric_and_legacy_fallback():
    """VADAnalyzer._run_analyzer updates start frames cleanly and supports legacy trackers."""
    from pipecat.audio.vad.vad_analyzer import VADAnalyzer, VADParams, VADState

    class StubVAD(VADAnalyzer):
        def __init__(self, params, dynamic_tracker=None, conf=0.72):
            self._conf = conf
            super().__init__(sample_rate=8000, params=params, dynamic_tracker=dynamic_tracker)
            self.set_sample_rate(8000)

        def num_frames_required(self) -> int:
            return 256

        def voice_confidence(self, buffer: bytes) -> float:
            return self._conf

    # Asymmetric enabled: while bot speaks, conf=0.72 (< 0.77 boosted gate) is blocked
    cfg = DynamicNoiseFloorConfig(
        enabled=False,
        static_threshold=0.20,
        static_confidence=0.65,
        normal_start_secs=0.20,
        asymmetric_enabled=True,
        speaking_volume_boost=0.15,
        speaking_start_secs=0.28,
        speaking_confidence_boost=0.12,
    )
    tracker = DynamicNoiseFloorTracker(cfg)
    tracker.set_bot_speaking(True)
    vad = StubVAD(VADParams(min_volume=0.20, confidence=0.65, start_secs=0.20), dynamic_tracker=tracker, conf=0.72)
    vad._get_smoothed_volume = lambda _audio: 0.45

    chunk = b"\x00\x10" * 256
    state = vad._run_analyzer(chunk)
    assert state == VADState.QUIET
    assert vad._vad_start_frames == round(0.28 / (256 / 8000))

    # Legacy mock tracker without get_effective_parameters() works cleanly (E21)
    class LegacyTracker:
        config = type("Cfg", (), {"enabled": True, "asymmetric_enabled": False})()

        def update_and_get_threshold(self, smoothed_volume, confidence, vad_state_quiet):
            return 0.20

    legacy_vad = StubVAD(VADParams(min_volume=0.20, confidence=0.65, start_secs=0.20), dynamic_tracker=LegacyTracker(), conf=0.80)
    legacy_vad._get_smoothed_volume = lambda _audio: 0.50
    assert legacy_vad._run_analyzer(chunk) == VADState.STARTING


def test_asymmetric_vad_silent_mode_no_confidence_inflation():
    """Silent mode must return exact configured base_confidence even with high _noise_floor."""
    config = DynamicNoiseFloorConfig(
        enabled=True,
        static_threshold=0.35,
        static_confidence=0.70,
        normal_start_secs=0.10,
        asymmetric_enabled=True,
        speaking_volume_boost=0.15,
        speaking_start_secs=0.28,
        speaking_confidence_boost=0.12,
        min_confidence_clamp=0.55,
        max_confidence_clamp=0.90,
    )
    tracker = DynamicNoiseFloorTracker(config)
    tracker._noise_floor = 0.35  # High background noise floor

    # Bot silent -> exact base_confidence (0.70), never inflated to 0.75
    _, start_s, conf_s = tracker.get_effective_parameters(0.20, 0.50, True, False)
    assert start_s == pytest.approx(0.10)
    assert conf_s == pytest.approx(0.70)

    # Low configured confidence (0.45) is also preserved in silent mode (not clamped up to 0.55)
    tracker.config.static_confidence = 0.45
    _, _, conf_low = tracker.get_effective_parameters(0.20, 0.50, True, False)
    assert conf_low == pytest.approx(0.45)

    # Very high configured confidence (0.95) is not downgraded to 0.90 while bot speaks
    tracker.config.static_confidence = 0.95
    tracker.set_bot_speaking(True)
    _, _, conf_high = tracker.get_effective_parameters(0.20, 0.50, True, False)
    assert conf_high == pytest.approx(0.95)


