# Voice Pipeline Configuration Reference: Silero VAD, Turn Timeouts & Sarvam STT

This document captures the verified production configurations from:
- **General Inbound / Concierge Profile:** Workflow `152` (*Deepti Courtyard, Rourkela - Aarti Reservation Concierge*)
- **Outbound Sales Profile:** Workflow `150` (*Talkar AI - Doctor & Clinic Outreach*)

---

## 1. Side-by-Side Comparison

| Setting | General Inbound (`152` Deepti) | Outbound Sales (`150` Clinic) | Notes |
| :--- | :--- | :--- | :--- |
| **`turn_silence_timeout_secs`** | `0.7s` | `0.5s` | Outbound sales uses `0.5s` for snappy replies; inbound uses `0.7s` so callers can pause to check details. |
| **`smart_turn_stop_secs`** | `1.7s` | `0.8s` | Shorter Smart Turn window keeps outbound sales fast and responsive. |
| **`user_turn_stop_timeout`** | `2.0s` | `2.0s` | Watchdog fallback if STT/Smart Turn stalls. |
| **`max_user_idle_timeout_seconds`** | `12.0s` | `7.0s` | Outbound nudges faster on dead air / hold / IVR. |
| **`turn_start_strategy`** | `"min_words"` (`2`) | `"min_words"` (`2`) | Prevents 1-word backchannels (`"hmm"`, `"ok"`) from interrupting mid-sentence. |
| **`turn_stop_strategy`** | `"turn_analyzer"` | `"turn_analyzer"` | Local Smart Turn v3 + `SpeechTimeoutUserTurnStopStrategy` fallback. |
| **`allow_transcription_fallback`** | `false` | `false` | Keeps background chatter out; requires Silero VAD confirmation. |
| **`boost_affirmations`** | `true` | `true` | Helps short `"Yes"` / `"Yeah"` / `"Ji"` turns pass cleanly. |

---

## 2. Silero VAD, Dynamic Noise Floor & Asymmetric VAD (Shared Baseline)

Both profiles use the same battle-tested Silero VAD + noise-floor configuration:

```json
{
  "vad_min_volume": 0.35,
  "vad_confidence": 0.7,
  "vad_start_secs": 0.1,
  "vad_stop_secs": 0.25,
  "dynamic_noise_floor": true,
  "dynamic_noise_floor_margin": 0.15,
  "dynamic_noise_floor_min": 0.15,
  "dynamic_noise_floor_max": 0.55,
  "enable_asymmetric_vad": true,
  "asymmetric_speaking_volume_boost": 0.15,
  "asymmetric_speaking_start_secs": 0.28,
  "asymmetric_speaking_confidence_boost": 0.12
}
```

- **Silent mode (waiting for caller):** Uses exact `vad_confidence = 0.7` and `vad_start_secs = 0.1s` so single-word replies (`"Yes"`, `"Yeah"`, `"Sushmita"`) are caught reliably.
- **Bot speaking (interruption protection):** Boosts to `+0.15` volume, `0.28s` start duration, and `+0.12` confidence (`0.82`) to block background noise and PSTN echo while the bot speaks, dropping immediately on `BotStoppedSpeakingFrame`.

---

## 3. Sarvam STT (`saaras:v4-legacy`) — Golden Base Setting

Use this exact **Golden Base** configuration across all workflows:

```json
{
  "provider": "sarvam",
  "model": "saaras:v4-legacy",
  "language": "unknown",
  "mode": "transcribe",
  "high_vad_sensitivity": false,
  "start_speech_volume_threshold": -47.0,
  "positive_speech_threshold": 0.5,
  "min_speech_frames": 1
}
```

| Setting | Workflow `152` (Deepti) | Workflow `150` (Current) | Golden Base (Standard) |
| :--- | :--- | :--- | :--- |
| **`model`** | `"saaras:v4-legacy"` | `"saaras:v4-legacy"` | `"saaras:v4-legacy"` |
| **`language`** | `"unknown"` | `"unknown"` | `"unknown"` |
| **`mode`** | `"transcribe"` | `"transcribe"` | `"transcribe"` |
| **`high_vad_sensitivity`** | `false` | `false` | **`false`** |
| **`start_speech_volume_threshold`** | `-47.0` | `-42.0` *(update to `-47.0`)* | **`-47.0`** |
| **`positive_speech_threshold`** | `0.5` | `0.65` *(update to `0.5`)* | **`0.5`** |
| **`min_speech_frames`** | `1` | `1` | **`1`** (`30ms`) |

### Why `-47.0 / 0.5 / 1` (`high_vad_sensitivity: false`)
- At `-42.0 / 0.65`, Sarvam drops soft-spoken `"Yes"` / `"Yeah"` utterances even when Silero VAD catches them (`run_id=19415` and `user (23).wav`: `2/5` transcribed at `-42 / 0.65 / 2` vs `5/5` transcribed in our `-48 / 0.50 / 1` sandbox run).
- Keeping `allow_transcription_fallback = false` ensures Silero VAD + Dynamic Noise Floor still blocks ambient room chatter from triggering the LLM.
- Recommended update on Workflow `150`: apply the Golden Base Sarvam settings (`-47.0 / 0.5 / 1`) while keeping `150`'s snappier outbound timeouts (`turn_silence_timeout_secs = 0.5`, `smart_turn_stop_secs = 0.8`, `max_user_idle_timeout_seconds = 7.0`).

---

## 4. Per-Node Latency Overrides (`silence_timeout_secs` & `delayed_start`)

| Workflow | Node | `silence_timeout_secs` | `delayed_start` | Why |
| :--- | :--- | :--- | :--- | :--- |
| **`150` (Clinic)** | `Start` | **`0.3s`** | `1.2s` | Ultra-fast response to 1–2 word pickup/routing replies (`"Yes"`, `"Doctor speaking"`, `"Front desk"`) so busy doctors don't hang up during dead air. `1.2s` delay avoids talking over pickup `"Hello?"`. |
| **`150` (Clinic)** | `IVR / Hold Check` | **`3.0s`** | — | Prevents Tara from talking over 1–2.5s gaps between IVR menu prompts or hold-music transitions. |
| **`150` (Clinic)** | `Doctor`, `Team Member`, `End Call` | *inherits `0.5s`* | — | Balanced snappy sales conversation pace. |
| **`152` (Deepti)** | `Start` | *inherits `0.7s`* | `0.7s` | Inbound callers expect a quick greeting (`0.7s` delay) and patient listening (`0.7s` silence) while checking booking dates. |
| **`152` (Deepti)** | `Reservation Desk`, `End Call` | *inherits `0.7s`* | — | Gives guests room to pause mid-sentence. |
