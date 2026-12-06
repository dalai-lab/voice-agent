"""One-time batch script to pre-generate static MP3 previews for Deepgram Aura-2 voices.

Usage:
    TALKAR_DEEPGRAM_KEY=... python scripts/generate_deepgram_previews.py
"""

import os
from pathlib import Path

import httpx

DEEPGRAM_VOICES = [
    ("aura-2-thalia-en", "Claire", "en", "Hello! I am Claire, your AI voice assistant. How can I help you today?"),
    ("aura-2-helena-en", "Elena", "en", "Hello! I am Elena, your AI voice assistant. How can I help you today?"),
    ("aura-2-apollo-en", "Marcus", "en", "Hello! I am Marcus, your AI voice assistant. How can I help you today?"),
    ("aura-2-orion-en", "David", "en", "Hello! I am David, your AI voice assistant. How can I help you today?"),
    ("aura-2-draco-en", "Arthur", "en", "Hello! I am Arthur, your AI voice assistant. How can I help you today?"),
    ("aura-2-pandora-en", "Charlotte", "en", "Hello! I am Charlotte, your AI voice assistant. How can I help you today?"),
    ("aura-2-hyperion-en", "Liam", "en", "Hello! I am Liam, your AI voice assistant. How can I help you today?"),
    ("aura-2-celeste-es", "Sofia", "es", "¡Hola! Soy Sofia, tu asistente de voz con IA. ¿Cómo puedo ayudarte hoy?"),
    ("aura-2-nestor-es", "Mateo", "es", "¡Hola! Soy Mateo, tu asistente de voz con IA. ¿Cómo puedo ayudarte hoy?"),
    ("aura-2-agathe-fr", "Camille", "fr", "Bonjour ! Je suis Camille, votre assistante vocale IA. Comment puis-je vous aider aujourd'hui ?"),
    ("aura-2-viktoria-de", "Hannah", "de", "Hallo! Ich bin Hannah, Ihre KI-Sprachassistentin. Wie kann ich Ihnen heute helfen?"),
]

OUT_DIR = Path(__file__).resolve().parent.parent / "ui" / "public" / "voice-previews"


def _load_key() -> str:
    key = os.getenv("TALKAR_DEEPGRAM_KEY", "").strip()
    if key:
        return key
    apikeys_path = Path(__file__).resolve().parent.parent.parent / "APIKEYS"
    if apikeys_path.exists():
        for line in apikeys_path.read_text().splitlines():
            if line.strip().startswith("TALKAR_DEEPGRAM_KEY="):
                return line.split("=", 1)[1].strip().strip('"').strip("'")
    raise RuntimeError("TALKAR_DEEPGRAM_KEY not found")


def main() -> None:
    api_key = _load_key()
    headers = {
        "Authorization": f"Token {api_key}",
        "Content-Type": "application/json",
    }

    ok = 0
    failed = 0
    with httpx.Client(timeout=30.0) as client:
        for voice_id, _name, lang, text in DEEPGRAM_VOICES:
            voice_dir = OUT_DIR / voice_id
            voice_dir.mkdir(parents=True, exist_ok=True)
            out_file = voice_dir / f"{lang}.mp3"
            if out_file.exists() and out_file.stat().st_size > 1000:
                ok += 1
                continue
            url = f"https://api.deepgram.com/v1/speak?model={voice_id}&encoding=mp3"
            try:
                resp = client.post(url, json={"text": text}, headers=headers)
                if resp.status_code == 200 and len(resp.content) > 500:
                    out_file.write_bytes(resp.content)
                    ok += 1
                else:
                    failed += 1
                    print(f"FAIL {voice_id}: {resp.status_code} {resp.text[:120]}")
            except Exception as exc:
                failed += 1
                print(f"ERR {voice_id}: {exc}")

    print(f"Done: {ok} generated, {failed} failed -> {OUT_DIR}")


if __name__ == "__main__":
    main()
