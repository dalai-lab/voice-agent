"""Unit tests for voice-agent Platform Safety Shutdown gating & HTTP status mapping."""

from api.errors.telephony_errors import TELEPHONY_ERROR_MESSAGES, TelephonyError
from api.services.quota_service import http_status_for_quota_denial


def test_http_status_for_quota_denial():
    assert http_status_for_quota_denial("platform_safety_shutdown") == 503
    assert http_status_for_quota_denial("platform_safety_test") == 503
    assert http_status_for_quota_denial("billing_service_unavailable") == 503
    assert http_status_for_quota_denial("insufficient_balance") == 402
    assert http_status_for_quota_denial(None) == 402


def test_telephony_error_platform_maintenance_defined():
    assert TelephonyError.PLATFORM_MAINTENANCE in TELEPHONY_ERROR_MESSAGES
    msg = TELEPHONY_ERROR_MESSAGES[TelephonyError.PLATFORM_MAINTENANCE].lower()
    assert "maintenance" in msg
    assert "quota" not in msg
