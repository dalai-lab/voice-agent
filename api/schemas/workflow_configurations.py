import os
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from api.constants import (
    MAX_TEXT_CHAT_INACTIVITY_TIMEOUT_SECONDS,
    MIN_TEXT_CHAT_INACTIVITY_TIMEOUT_SECONDS,
    TEXT_CHAT_INACTIVITY_TIMEOUT_SECONDS,
)

DEFAULT_MAX_CALL_DURATION_SECONDS = 300
# Hard ceiling on configurable call duration. Must stay <= the concurrency
# rate limiter's stale_call_timeout (40 min / 2400s): a call running past that has
# its slot purged as stale and the org concurrency limit under-counts.
MAX_CALL_DURATION_SECONDS = int(os.getenv("MAX_CALL_DURATION_SECONDS", "1800"))
DEFAULT_MAX_USER_IDLE_TIMEOUT_SECONDS = 10.0
DEFAULT_SMART_TURN_STOP_SECS = 2.0
DEFAULT_TURN_START_STRATEGY = "default"
DEFAULT_TURN_START_MIN_WORDS = 3
DEFAULT_PROVISIONAL_VAD_PAUSE_SECS = 1.5
DEFAULT_TURN_STOP_STRATEGY = "transcription"
DEFAULT_CONTEXT_COMPACTION_ENABLED = False

# Constants for Turn Detection & Voice Sensitivity
DEFAULT_VAD_MIN_VOLUME: float = 0.35
MIN_VAD_MIN_VOLUME: float = 0.05
MAX_VAD_MIN_VOLUME: float = 0.80

DEFAULT_VAD_CONFIDENCE: float = 0.70
MIN_VAD_CONFIDENCE: float = 0.30
MAX_VAD_CONFIDENCE: float = 0.90

DEFAULT_VAD_START_SECS: float = 0.2
MIN_VAD_START_SECS: float = 0.05
MAX_VAD_START_SECS: float = 0.50

DEFAULT_VAD_STOP_SECS: float = 0.25
MIN_VAD_STOP_SECS: float = 0.10
MAX_VAD_STOP_SECS: float = 1.00

DEFAULT_USER_TURN_STOP_TIMEOUT: float = 3.5
MIN_USER_TURN_STOP_TIMEOUT: float = 1.0
MAX_USER_TURN_STOP_TIMEOUT: float = 15.0

DEFAULT_EXTERNAL_TURN_USER_STOP_TIMEOUT: float = 4.0

DEFAULT_TURN_SILENCE_TIMEOUT_SECS: float = 0.75
MIN_TURN_SILENCE_TIMEOUT_SECS: float = 0.3
MAX_TURN_SILENCE_TIMEOUT_SECS: float = 3.0

DEFAULT_ALLOW_TRANSCRIPTION_FALLBACK: bool = False

DEFAULT_DYNAMIC_NOISE_FLOOR: bool = False
DEFAULT_DYNAMIC_NOISE_FLOOR_MARGIN: float = 0.15
MIN_DYNAMIC_NOISE_FLOOR_MARGIN: float = 0.05
MAX_DYNAMIC_NOISE_FLOOR_MARGIN: float = 0.35

DEFAULT_DYNAMIC_NOISE_FLOOR_MIN: float = 0.15
MIN_DYNAMIC_NOISE_FLOOR_MIN: float = 0.05
MAX_DYNAMIC_NOISE_FLOOR_MIN: float = 0.35

DEFAULT_DYNAMIC_NOISE_FLOOR_MAX: float = 0.55
MIN_DYNAMIC_NOISE_FLOOR_MAX: float = 0.35
MAX_DYNAMIC_NOISE_FLOOR_MAX: float = 0.75

# Smart Asymmetric VAD Configuration Defaults
DEFAULT_ENABLE_ASYMMETRIC_VAD: bool = False
DEFAULT_ASYMMETRIC_VAD_SPEAKING_VOLUME_BOOST: float = 0.15
DEFAULT_ASYMMETRIC_VAD_SPEAKING_START_SECS: float = 0.28
DEFAULT_ASYMMETRIC_VAD_SPEAKING_CONFIDENCE_BOOST: float = 0.12
DEFAULT_ASYMMETRIC_VAD_MAX_CONFIDENCE_CLAMP: float = 0.90
DEFAULT_ASYMMETRIC_VAD_MIN_CONFIDENCE_CLAMP: float = 0.55

MIN_ASYMMETRIC_VAD_VOLUME_BOOST: float = 0.05
MAX_ASYMMETRIC_VAD_VOLUME_BOOST: float = 0.35
MIN_ASYMMETRIC_VAD_START_SECS: float = 0.18
MAX_ASYMMETRIC_VAD_START_SECS: float = 0.45
MIN_ASYMMETRIC_VAD_CONFIDENCE_BOOST: float = 0.02
MAX_ASYMMETRIC_VAD_CONFIDENCE_BOOST: float = 0.25

# Carrier RTP Loopback Detector Defaults
DEFAULT_ENABLE_CARRIER_LOOPBACK_DETECTOR: bool = True
DEFAULT_CARRIER_LOOPBACK_DRY_RUN: bool = False


class ExternalPBXFieldMapping(BaseModel):
    """Map one gathered-context value to a provider-native field."""

    context_path: str = Field(min_length=1, max_length=255)
    destination_field: str = Field(pattern=r"^[A-Za-z][A-Za-z0-9_]{0,63}$")

    @field_validator("context_path", mode="before")
    @classmethod
    def strip_context_path(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else value

    @field_validator("destination_field", mode="before")
    @classmethod
    def strip_destination_field(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else value


class AmbientNoiseConfigurationDefaults(BaseModel):
    model_config = ConfigDict(extra="allow")

    enabled: bool = False
    volume: float = 0.3


class NoiseCancellationConfigurationDefaults(BaseModel):
    model_config = ConfigDict(extra="allow")

    enabled: bool = False
    mode: Literal["balanced", "aggressive"] = "balanced"


class WorkflowConfigurationDefaults(BaseModel):
    model_config = ConfigDict(extra="allow")

    @model_validator(mode="before")
    @classmethod
    def _treat_null_as_unset(cls, data):
        # Stored configs (and older clients) carry explicit JSON nulls for
        # keys the user never configured; dropping them lets the field
        # defaults apply instead of failing validation.
        if isinstance(data, dict):
            return {k: v for k, v in data.items() if v is not None}
        return data

    ambient_noise_configuration: AmbientNoiseConfigurationDefaults = Field(
        default_factory=AmbientNoiseConfigurationDefaults
    )
    noise_cancellation_configuration: NoiseCancellationConfigurationDefaults = Field(
        default_factory=NoiseCancellationConfigurationDefaults
    )
    max_call_duration: int = Field(
        default=DEFAULT_MAX_CALL_DURATION_SECONDS,
        gt=0,
        le=MAX_CALL_DURATION_SECONDS,
    )
    max_user_idle_timeout: float = DEFAULT_MAX_USER_IDLE_TIMEOUT_SECONDS
    smart_turn_stop_secs: float = DEFAULT_SMART_TURN_STOP_SECS
    turn_start_strategy: Literal["default", "min_words", "provisional_vad"] = (
        DEFAULT_TURN_START_STRATEGY
    )
    turn_start_min_words: int = DEFAULT_TURN_START_MIN_WORDS
    provisional_vad_pause_secs: float = DEFAULT_PROVISIONAL_VAD_PAUSE_SECS
    turn_stop_strategy: Literal["transcription", "turn_analyzer"] = (
        DEFAULT_TURN_STOP_STRATEGY
    )
    dictionary: str = ""
    context_compaction_enabled: bool = DEFAULT_CONTEXT_COMPACTION_ENABLED
    text_chat_inactivity_timeout_seconds: int = Field(
        default=TEXT_CHAT_INACTIVITY_TIMEOUT_SECONDS,
        ge=MIN_TEXT_CHAT_INACTIVITY_TIMEOUT_SECONDS,
        le=MAX_TEXT_CHAT_INACTIVITY_TIMEOUT_SECONDS,
    )
    external_pbx_field_mappings: list[ExternalPBXFieldMapping] = Field(
        default_factory=list,
        max_length=100,
    )
    vad_min_volume: float = Field(
        default=DEFAULT_VAD_MIN_VOLUME,
        ge=MIN_VAD_MIN_VOLUME,
        le=MAX_VAD_MIN_VOLUME,
        description="Audio loudness threshold for detecting human voice. Lower detects whispers and quiet 'yes'.",
    )
    vad_confidence: float = Field(
        default=DEFAULT_VAD_CONFIDENCE,
        ge=MIN_VAD_CONFIDENCE,
        le=MAX_VAD_CONFIDENCE,
        description="Silero VAD speech probability threshold.",
    )
    vad_start_secs: float = Field(
        default=DEFAULT_VAD_START_SECS,
        ge=MIN_VAD_START_SECS,
        le=MAX_VAD_START_SECS,
        description="Continuous speech duration (seconds) before VAD marks speech started.",
    )
    vad_stop_secs: float = Field(
        default=DEFAULT_VAD_STOP_SECS,
        ge=MIN_VAD_STOP_SECS,
        le=MAX_VAD_STOP_SECS,
        description="Silence duration before VAD marks speech ended.",
    )
    user_turn_stop_timeout: float = Field(
        default=DEFAULT_USER_TURN_STOP_TIMEOUT,
        ge=MIN_USER_TURN_STOP_TIMEOUT,
        le=MAX_USER_TURN_STOP_TIMEOUT,
        description="Safety timeout (seconds) to force user turn completion if transcriber/analyzer stalls.",
    )
    turn_silence_timeout_secs: float = Field(
        default=DEFAULT_TURN_SILENCE_TIMEOUT_SECS,
        ge=MIN_TURN_SILENCE_TIMEOUT_SECS,
        le=MAX_TURN_SILENCE_TIMEOUT_SECS,
        description="Silence duration after user speech before bot generates response.",
    )
    boost_affirmations: bool = Field(
        default=True,
        description="Inject acoustic keyterm boosts for short affirmations ('yes', 'no', 'yeah', 'correct').",
    )
    allow_transcription_fallback: bool = Field(
        default=DEFAULT_ALLOW_TRANSCRIPTION_FALLBACK,
        description="When true, allows speech-to-text transcriptions to start user turns if Silero VAD missed speech onset. When false, user turns can only start from local acoustic VAD detection.",
    )
    dynamic_noise_floor: bool = Field(
        default=DEFAULT_DYNAMIC_NOISE_FLOOR,
        description="Enable dynamic noise floor tracking to auto-calibrate voice sensitivity to ambient room acoustics.",
    )
    dynamic_noise_floor_margin: float = Field(
        default=DEFAULT_DYNAMIC_NOISE_FLOOR_MARGIN,
        ge=MIN_DYNAMIC_NOISE_FLOOR_MARGIN,
        le=MAX_DYNAMIC_NOISE_FLOOR_MARGIN,
        description="Floating volume margin added above the measured ambient noise floor.",
    )
    dynamic_noise_floor_min: float = Field(
        default=DEFAULT_DYNAMIC_NOISE_FLOOR_MIN,
        ge=MIN_DYNAMIC_NOISE_FLOOR_MIN,
        le=MAX_DYNAMIC_NOISE_FLOOR_MIN,
        description="Minimum volume threshold clamp in quiet environments.",
    )
    dynamic_noise_floor_max: float = Field(
        default=DEFAULT_DYNAMIC_NOISE_FLOOR_MAX,
        ge=MIN_DYNAMIC_NOISE_FLOOR_MAX,
        le=MAX_DYNAMIC_NOISE_FLOOR_MAX,
        description="Maximum volume threshold clamp in noisy environments.",
    )
    enable_asymmetric_vad: bool = Field(
        default=DEFAULT_ENABLE_ASYMMETRIC_VAD,
        description=(
            "When true, automatically elevates volume thresholds, neural speech confidence, and speech "
            "onset duration while the agent is speaking to prevent background chatter from causing premature barge-in."
        ),
    )
    asymmetric_speaking_volume_boost: float = Field(
        default=DEFAULT_ASYMMETRIC_VAD_SPEAKING_VOLUME_BOOST,
        ge=MIN_ASYMMETRIC_VAD_VOLUME_BOOST,
        le=MAX_ASYMMETRIC_VAD_VOLUME_BOOST,
        description="Additional volume floor added to the VAD threshold while the bot is speaking.",
    )
    asymmetric_speaking_start_secs: float = Field(
        default=DEFAULT_ASYMMETRIC_VAD_SPEAKING_START_SECS,
        ge=MIN_ASYMMETRIC_VAD_START_SECS,
        le=MAX_ASYMMETRIC_VAD_START_SECS,
        description="Continuous speech duration (in seconds) required to interrupt the bot while it is speaking.",
    )
    asymmetric_speaking_confidence_boost: float = Field(
        default=DEFAULT_ASYMMETRIC_VAD_SPEAKING_CONFIDENCE_BOOST,
        ge=MIN_ASYMMETRIC_VAD_CONFIDENCE_BOOST,
        le=MAX_ASYMMETRIC_VAD_CONFIDENCE_BOOST,
        description="Additional neural confidence required to interrupt the bot while it is speaking.",
    )
    enable_carrier_loopback_detector: bool = Field(
        default=DEFAULT_ENABLE_CARRIER_LOOPBACK_DETECTOR,
        description="Automatically detect PSTN carrier RTP hairpin loopbacks during call start and abort/retry.",
    )
    carrier_loopback_dry_run: bool = Field(
        default=DEFAULT_CARRIER_LOOPBACK_DRY_RUN,
        description="When true, logs carrier loopback detection telemetry without terminating the call.",
    )
    call_outcome_mode: Literal["auto", "custom"] = Field(
        default="auto",
        description="Post-call outcome evaluation mode: 'auto' uses workflow node goals, 'custom' uses call_outcome_prompt.",
    )
    call_outcome_prompt: str = Field(
        default="",
        max_length=2000,
        description="Optional custom criteria for classifying connected calls as completed, partial, or failed.",
    )


class TextChatInactivityTimeoutConstraints(BaseModel):
    """Backend-owned timeout metadata consumed by generated API clients."""

    default_seconds: int = TEXT_CHAT_INACTIVITY_TIMEOUT_SECONDS
    minimum_seconds: int = MIN_TEXT_CHAT_INACTIVITY_TIMEOUT_SECONDS
    maximum_seconds: int = MAX_TEXT_CHAT_INACTIVITY_TIMEOUT_SECONDS


def get_default_workflow_configurations() -> WorkflowConfigurationDefaults:
    return WorkflowConfigurationDefaults()


def get_golden_baseline_workflow_configurations() -> dict[str, object]:
    """Return the production Golden Baseline configurations for newly created workflows."""
    return {
        "turn_stop_strategy": "turn_analyzer",
        "smart_turn_stop_secs": 1.7,
        "turn_silence_timeout_secs": 0.7,
        "user_turn_stop_timeout": 2.0,
        "allow_transcription_fallback": False,
        "dynamic_noise_floor": True,
        "dynamic_noise_floor_margin": 0.15,
        "dynamic_noise_floor_min": 0.15,
        "dynamic_noise_floor_max": 0.55,
        "vad_min_volume": 0.35,
        "vad_confidence": 0.70,
        "vad_start_secs": 0.20,
        "vad_stop_secs": 0.25,
        "enable_asymmetric_vad": True,
        "asymmetric_speaking_volume_boost": 0.15,
        "asymmetric_speaking_start_secs": 0.28,
        "asymmetric_speaking_confidence_boost": 0.12,
        "turn_start_strategy": "default",
        "turn_start_min_words": 2,
        "boost_affirmations": True,
        "ambient_noise_configuration": {"enabled": True, "volume": 0.4},
        "noise_cancellation_configuration": {"enabled": False, "mode": "balanced"},
        "max_user_idle_timeout": 7.0,
        "context_compaction_enabled": True,
        "enable_carrier_loopback_detector": True,
    }
