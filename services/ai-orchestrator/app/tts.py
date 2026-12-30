import asyncio
import logging
import os
import re

import edge_tts
import httpx

logger = logging.getLogger("caloricheck.tts")

VOICES: dict[str, dict[str, str]] = {
    "dmitry": {
        "edge": "ru-RU-DmitryNeural",
        "rate": "+4%",
        "pitch": "+0Hz",
        "openai": "sage",
        "elevenlabs": os.getenv("ELEVENLABS_VOICE_DMITRY", "pNInz6obpgDQGcFmaJgB"),
        "yandex": "filipp",
        "label": "Дмитрий",
    },
    "svetlana": {
        "edge": "ru-RU-SvetlanaNeural",
        "rate": "+3%",
        "pitch": "+0Hz",
        "openai": "coral",
        "elevenlabs": os.getenv("ELEVENLABS_VOICE_SVETLANA", "EXAVITQu4vr4xnSDxMaL"),
        "yandex": "marina",
        "label": "Светлана",
    },
}

DEFAULT_VOICE = "dmitry"
TTS_PROVIDER = os.getenv("TTS_PROVIDER", "edge").strip().lower()

_tts_http = httpx.AsyncClient(
    timeout=httpx.Timeout(18.0, connect=5.0),
    limits=httpx.Limits(max_connections=32, max_keepalive_connections=16),
)

_EMOJI_RE = re.compile(
    "["
    "\U0001F300-\U0001F9FF"
    "\U0001FA00-\U0001FAFF"
    "\U00002600-\U000027BF"
    "]+",
    flags=re.UNICODE,
)


def normalize_voice_id(voice_id: str | None) -> str:
    key = (voice_id or "").strip().lower()
    return key if key in VOICES else DEFAULT_VOICE


def clean_text_for_speech(text: str) -> str:
    """Strip markdown, emojis, and expand Russian nutrition abbreviations so TTS sounds natural."""
    s = re.sub(r"<think>.*?</think>", "", text, flags=re.DOTALL)
    s = _EMOJI_RE.sub(" ", s)
    # Strip markdown links [label](url) -> label
    s = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", s)
    # Strip bold/italic/code/heading markers
    s = re.sub(r"[*_`#~>]+", " ", s)
    # Replace bullet dashes at line starts with gentle pause
    s = re.sub(r"(?m)^\s*[-•—]+\s+", "", s)
    # Expand common Russian nutrition abbreviations
    s = re.sub(r"\bккал\b\.?", "килокалорий", s, flags=re.IGNORECASE)
    s = re.sub(r"\bБЖУ\b", "белки, жиры и углеводы", s)
    s = re.sub(r"\bTDEE\b", "суточный расход", s, flags=re.IGNORECASE)
    s = re.sub(r"\bBMR\b", "базовый обмен", s, flags=re.IGNORECASE)
    s = re.sub(r"(\d+)\s*г\b\.?", r"\1 граммов", s)
    s = re.sub(r"(\d+)\s*кг\b\.?", r"\1 килограммов", s)
    s = re.sub(r"(\d+)\s*мл\b\.?", r"\1 миллилитров", s)
    s = re.sub(r"(\d+)\s*мин\b\.?", r"\1 минут", s)
    # Collapse whitespace & newlines into clean sentences
    s = re.sub(r"\n+", ". ", s)
    s = re.sub(r"\s{2,}", " ", s)
    s = re.sub(r"\.\s*\.", ".", s)
    return s.strip()[:1800]


async def _synth_elevenlabs(clean: str, voice_id: str) -> bytes | None:
    api_key = os.getenv("ELEVENLABS_API_KEY", "").strip()
    if not api_key:
        return None
    el_voice = VOICES[voice_id]["elevenlabs"]
    model_id = os.getenv("ELEVENLABS_MODEL", "eleven_flash_v2_5")
    url = f"https://api.elevenlabs.io/v1/text-to-speech/{el_voice}/stream"
    try:
        r = await _tts_http.post(
            url,
            headers={
                "xi-api-key": api_key,
                "Content-Type": "application/json",
                "Accept": "audio/mpeg",
            },
            json={
                "text": clean,
                "model_id": model_id,
                "voice_settings": {
                    "stability": 0.48,
                    "similarity_boost": 0.78,
                    "style": 0.2,
                },
            },
        )
        if r.status_code == 200 and r.content:
            return r.content
        logger.warning("ElevenLabs TTS status %d: %s", r.status_code, r.text[:160])
    except Exception as exc:
        logger.warning("ElevenLabs TTS error: %s", exc)
    return None


async def _synth_openai(clean: str, voice_id: str) -> bytes | None:
    api_key = os.getenv("OPENAI_API_KEY", "").strip()
    if not api_key:
        return None
    base_url = os.getenv("OPENAI_TTS_BASE_URL", "https://api.openai.com/v1").rstrip("/")
    model = os.getenv("OPENAI_TTS_MODEL", "gpt-4o-mini-tts")
    oa_voice = VOICES[voice_id]["openai"]
    try:
        r = await _tts_http.post(
            f"{base_url}/audio/speech",
            headers={
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json",
            },
            json={
                "model": model,
                "voice": oa_voice,
                "input": clean,
                "response_format": "mp3",
                "instructions": "Говори на естественном русском языке, тепло, спокойно и поддерживающе, как внимательный коуч по питанию, в умеренном темпе.",
            },
        )
        if r.status_code == 200 and r.content:
            return r.content
        logger.warning("OpenAI TTS status %d: %s", r.status_code, r.text[:160])
    except Exception as exc:
        logger.warning("OpenAI TTS error: %s", exc)
    return None


async def _synth_yandex(clean: str, voice_id: str) -> bytes | None:
    api_key = os.getenv("YANDEX_TTS_API_KEY", "").strip()
    if not api_key:
        return None
    ya_voice = VOICES[voice_id]["yandex"]
    try:
        r = await _tts_http.post(
            "https://tts.api.cloud.yandex.net/speech/v1/tts:synthesize",
            headers={"Authorization": f"Api-Key {api_key}"},
            data={
                "text": clean,
                "lang": "ru-RU",
                "voice": ya_voice,
                "format": "mp3",
                "speed": "1.05",
            },
        )
        if r.status_code == 200 and r.content:
            return r.content
        logger.warning("Yandex TTS status %d: %s", r.status_code, r.text[:160])
    except Exception as exc:
        logger.warning("Yandex TTS error: %s", exc)
    return None


async def _synth_edge(clean: str, voice_id: str) -> bytes | None:
    cfg = VOICES[voice_id]
    for attempt in range(2):
        try:
            comm = edge_tts.Communicate(
                text=clean,
                voice=cfg["edge"],
                rate=cfg["rate"],
                pitch=cfg["pitch"],
            )
            chunks: list[bytes] = []
            async for chunk in comm.stream():
                if chunk.get("type") == "audio" and chunk.get("data"):
                    chunks.append(chunk["data"])
            if chunks:
                return b"".join(chunks)
        except Exception as exc:
            logger.warning("Edge TTS attempt %d failed (voice=%s): %s", attempt + 1, voice_id, exc)
            if attempt == 0:
                await asyncio.sleep(0.25)
    return None


async def synthesize_speech_mp3(text: str, voice_id: str | None = None) -> bytes | None:
    """Synthesize natural Russian speech to MP3 using configured provider with Edge fallback."""
    clean = clean_text_for_speech(text)
    if not clean:
        return None
    vid = normalize_voice_id(voice_id)

    if TTS_PROVIDER == "elevenlabs":
        audio = await _synth_elevenlabs(clean, vid)
        if audio:
            return audio
    elif TTS_PROVIDER == "openai":
        audio = await _synth_openai(clean, vid)
        if audio:
            return audio
    elif TTS_PROVIDER == "yandex":
        audio = await _synth_yandex(clean, vid)
        if audio:
            return audio

    return await _synth_edge(clean, vid)
