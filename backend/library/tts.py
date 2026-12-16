"""Offline text-to-speech with Kokoro (open-weight neural voices, runs on CPU).

The model files live in backend/models/ and are fetched by start.command.
Nothing leaves the machine.
"""
import io
import threading
import wave
from collections import OrderedDict

from django.conf import settings

MODEL_FILE = "kokoro-v1.0.onnx"
VOICES_FILE = "voices-v1.0.bin"

# Two warm, gentle voices.
VOICES = {
    "female": "af_heart",
    "male": "am_michael",
}

MIN_SPEED, MAX_SPEED = 0.5, 2.0
MAX_CHARS = 1200
_CACHE_SIZE = 300  # ~5 s clips at 24 kHz/16-bit ≈ 250 KB each

_lock = threading.Lock()
_engine = None
_engine_error: str | None = None
_cache: "OrderedDict[tuple, bytes]" = OrderedDict()


def model_dir():
    return settings.FOLIO_TTS_DIR


def status() -> dict:
    if not settings.FOLIO_TTS_ENABLED:
        return {
            "ready": False,
            "reason": "Reading aloud isn't available on this site yet.",
            "voices": list(VOICES),
            "speed": {"min": MIN_SPEED, "max": MAX_SPEED},
        }
    missing = [f for f in (MODEL_FILE, VOICES_FILE) if not (model_dir() / f).exists()]
    try:
        import kokoro_onnx  # noqa: F401

        lib = True
    except Exception:  # noqa: BLE001
        lib = False
    ready = lib and not missing and _engine_error is None
    reason = None
    if not lib:
        reason = "The kokoro-onnx package isn't installed. Run start.command again."
    elif missing:
        reason = "The voice model isn't downloaded yet. Run start.command again."
    elif _engine_error:
        reason = _engine_error
    return {
        "ready": ready,
        "reason": reason,
        "voices": list(VOICES),
        "speed": {"min": MIN_SPEED, "max": MAX_SPEED},
    }


def _get_engine():
    global _engine, _engine_error
    if _engine is None:
        from kokoro_onnx import Kokoro

        try:
            _engine = Kokoro(str(model_dir() / MODEL_FILE), str(model_dir() / VOICES_FILE))
        except Exception as exc:  # noqa: BLE001
            _engine_error = f"The voice model failed to load: {exc}"
            raise
    return _engine


def _to_wav(samples, rate: int) -> bytes:
    import numpy as np

    # Even out loudness so both voices sit at the same comfortable level.
    rms = float(np.sqrt(np.mean(samples**2))) if samples.size else 0.0
    if rms > 1e-4:
        samples = samples * min(2.5, 0.085 / rms)
    peak = float(np.max(np.abs(samples))) if samples.size else 0.0
    if peak > 0.97:
        samples = samples * (0.97 / peak)
    pcm = (np.clip(samples, -1, 1) * 32767).astype("<i2")
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(pcm.tobytes())
    return buf.getvalue()


def synthesize(text: str, voice: str, speed: float) -> bytes:
    key = (voice, speed, text)
    with _lock:
        hit = _cache.get(key)
        if hit is not None:
            _cache.move_to_end(key)
            return hit
        import numpy as np

        samples, rate = _get_engine().create(text, voice=VOICES[voice], speed=speed, lang="en-us")
        data = _to_wav(np.asarray(samples, dtype=np.float32), rate)
        _cache[key] = data
        if len(_cache) > _CACHE_SIZE:
            _cache.popitem(last=False)
        return data
