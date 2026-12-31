import os
import subprocess
import tempfile
import numpy as np
from faster_whisper import WhisperModel

_model: WhisperModel | None = None


def get_whisper_model() -> WhisperModel:
    global _model
    if _model is None:
        model_name = os.getenv("WHISPER_MODEL", "small")
        device = os.getenv("WHISPER_DEVICE", "cpu")
        compute_type = os.getenv("WHISPER_COMPUTE_TYPE", "int8")
        _model = WhisperModel(model_name, device=device, compute_type=compute_type)
    return _model


def _decode_with_ffmpeg(input_path: str) -> np.ndarray:
    cmd = [
        "ffmpeg",
        "-nostdin",
        "-threads", "0",
        "-i", input_path,
        "-f", "f32le",
        "-acodec", "pcm_f32le",
        "-ac", "1",
        "-ar", "16000",
        "-",
    ]
    proc = subprocess.run(cmd, capture_output=True, check=False)
    if proc.returncode != 0:
        err_msg = proc.stderr.decode("utf-8", errors="ignore")[-300:]
        raise RuntimeError(f"ffmpeg decode failed: {err_msg}")
    return np.frombuffer(proc.stdout, dtype=np.float32)


def transcribe_audio_bytes(audio_bytes: bytes, suffix: str = ".webm") -> str:
    model = get_whisper_model()
    with tempfile.NamedTemporaryFile(suffix=suffix, delete=True) as tmp:
        tmp.write(audio_bytes)
        tmp.flush()
        audio_np = _decode_with_ffmpeg(tmp.name)
        if audio_np.size == 0:
            return ""
        segments, _ = model.transcribe(
            audio_np,
            beam_size=3,
            vad_filter=True,
            condition_on_previous_text=False,
        )
        text = " ".join(seg.text.strip() for seg in segments).strip()
        return text
