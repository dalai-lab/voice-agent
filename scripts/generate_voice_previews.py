"""One-time batch script to pre-generate static MP3 voice previews for Voice Studio.

Usage:
    TALKAR_SMALLEST_AI_KEY=... python scripts/generate_voice_previews.py
"""

import os
from pathlib import Path

import httpx

VOICES = [
    ("mishka", "Ananya"),
    ("rhea", "Kavya"),
    ("zariya", "Neha"),
    ("meher", "Meera"),
    ("kareena", "Diya"),
    ("inaaya", "Sana"),
    ("aairini", "Tara"),
    ("vyom", "Arjun"),
    ("reyansh", "Rohan"),
    ("ahan", "Kabir"),
    ("aayan", "Vikram"),
]

LANGUAGES = {
    "en": "Hello! I am {name}, your AI voice assistant. How can I help you today?",
    "hi": "नमस्ते! मैं {name} हूँ, आपकी एआई वॉइस असिस्टेंट। आज मैं आपकी कैसे मदद कर सकती हूँ?",
    "or": "ନମସ୍କାର! ମୁଁ {name}, ଆପଣଙ୍କ ଏଆଇ ଭଏସ୍ ଆସିଷ୍ଟାଣ୍ଟ। ଆଜି ମୁଁ ଆପଣଙ୍କୁ କିପରି ସାହାଯ୍ୟ କରିପାରିବି?",
    "bn": "নমস্কার! আমি {name}, আপনার এআই ভয়েস অ্যাসিস্ট্যান্ট। আজ আমি আপনাকে কীভাবে সাহায্য করতে পারি?",
    "ta": "வணக்கம்! நான் {name}, உங்கள் AI குரல் உதவியாளர். இன்று நான் உங்களுக்கு எப்படி உதவ முடியும்?",
    "te": "నమస్కారం! నేను {name}, మీ AI వాయిస్ అసిస్టెంట్. ఈ రోజు నేను మీకు ఎలా సహాయం చేయగలను?",
    "mr": "नमस्कार! मी {name}, तुमची एआय व्हॉइस असिस्टंट. आज मी तुम्हाला कशी मदत करू शकते?",
    "gu": "નમસ્તે! હું {name} છું, તમારી AI વૉઇસ આસિસ્ટન્ટ. આજે હું તમને કેવી રીતે મદદ કરી શકું?",
    "kn": "ನಮಸ್ಕಾರ! ನಾನು {name}, ನಿಮ್ಮ AI ಧ್ವನಿ ಸಹಾಯಕ. ಇಂದು ನಾನು ನಿಮಗೆ ಹೇಗೆ ಸಹಾಯ ಮಾಡಬಹುದು?",
    "ml": "നമസ്കാരം! ഞാൻ {name}, നിങ്ങളുടെ AI വോയ്‌സ് അസിസ്റ്റന്റ്. ഇന്ന് എനിക്ക് നിങ്ങളെ എങ്ങനെ സഹായിക്കാനാകും?",
    "pa": "ਸਤ ਸ੍ਰੀ ਅਕਾਲ! ਮੈਂ {name} ਹਾਂ, ਤੁਹਾਡੀ AI ਵਾਇਸ ਅਸਿਸਟੈਂਟ। ਅੱਜ ਮੈਂ ਤੁਹਾਡੀ ਕਿਵੇਂ ਮਦਦ ਕਰ ਸਕਦੀ ਹਾਂ?",
}

OUT_DIR = Path(__file__).resolve().parent.parent / "ui" / "public" / "voice-previews"
API_URL = "https://waves-api.smallest.ai/api/v1/lightning-v3.1/get_speech"


def _load_key() -> str:
    key = os.getenv("TALKAR_SMALLEST_AI_KEY", "").strip()
    if key:
        return key
    apikeys_path = Path(__file__).resolve().parent.parent.parent / "APIKEYS"
    if apikeys_path.exists():
        for line in apikeys_path.read_text().splitlines():
            if line.strip().startswith("TALKAR_SMALLEST_AI_KEY="):
                return line.split("=", 1)[1].strip().strip('"').strip("'")
    raise RuntimeError("TALKAR_SMALLEST_AI_KEY not found")


def main() -> None:
    api_key = _load_key()
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
    }

    ok = 0
    failed = 0
    with httpx.Client(timeout=30.0) as client:
        for voice_id, display_name in VOICES:
            voice_dir = OUT_DIR / voice_id
            voice_dir.mkdir(parents=True, exist_ok=True)
            for lang, template in LANGUAGES.items():
                out_file = voice_dir / f"{lang}.mp3"
                if out_file.exists() and out_file.stat().st_size > 1000:
                    ok += 1
                    continue
                payload = {
                    "text": template.format(name=display_name),
                    "voice_id": voice_id,
                    "sample_rate": 24000,
                    "speed": 1.0,
                    "output_format": "mp3",
                }
                try:
                    resp = client.post(API_URL, json=payload, headers=headers)
                    if resp.status_code == 200 and len(resp.content) > 500:
                        out_file.write_bytes(resp.content)
                        ok += 1
                    else:
                        failed += 1
                        print(f"FAIL {voice_id}/{lang}: {resp.status_code} {resp.text[:120]}")
                except Exception as exc:
                    failed += 1
                    print(f"ERR {voice_id}/{lang}: {exc}")

    print(f"Done: {ok} generated, {failed} failed -> {OUT_DIR}")


if __name__ == "__main__":
    main()
