"""Speech-to-text service: faster-whisper behind an OpenAI-style transcription endpoint.

The path and form fields follow OpenAI's API so a hosted provider can replace this service
by changing its address.
"""

import io
import logging
import os
import threading
import time
from contextlib import asynccontextmanager

import numpy as np
from av.error import FFmpegError
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from faster_whisper import WhisperModel, decode_audio
from faster_whisper.audio import pad_or_trim

MODEL = os.environ.get("WHISPER_MODEL", "large-v3-turbo")
THREADS = int(os.environ.get("WHISPER_THREADS", "4"))
LANGUAGES = [x.strip() for x in os.environ.get("WHISPER_LANGUAGES", "en,es").split(",") if x.strip()]
MAX_UPLOAD_BYTES = int(os.environ.get("MAX_UPLOAD_MB", "25")) * 1024 * 1024
SAMPLE_RATE = 16000

log = logging.getLogger("uvicorn.error")
model: "Whisper | None" = None
# One transcription at a time: a second one would only slow both down on a 4-core node.
busy = threading.Lock()


class Whisper(WhisperModel):
    """faster-whisper, limited to the user's languages and without encoding the start twice.

    Upstream encodes the first 30 seconds to detect the language, discards the result and encodes
    them again to transcribe. Encoding is most of the work on a CPU, so the result is kept here.
    """

    _kept = None  # (features, encoder output) from language detection

    def detect_language(self, audio=None, features=None, **_):
        if features is None:
            features = self.feature_extractor(audio)
        # The last frame is padding: transcription leaves it out too, so the inputs match.
        frames = min(features.shape[-1] - 1, self.feature_extractor.nb_max_frames)
        if frames < 10:  # under 0.1 s: nothing was said
            return LANGUAGES[0], 0.0, []
        start = pad_or_trim(features[..., :frames])
        output = super().encode(start)
        self._kept = (start, output)
        scores = {token[2:-2]: p for token, p in self.model.detect_language(output)[0]}
        best = max(LANGUAGES, key=lambda code: scores.get(code, 0.0))
        return best, scores.get(best, 0.0), list(scores.items())

    def encode(self, features):
        kept, self._kept = self._kept, None
        if kept is not None and np.array_equal(kept[0], features):
            return kept[1]
        return super().encode(features)


def load_model(name: str, threads: int) -> Whisper:
    return Whisper(name, device="cpu", compute_type="int8", cpu_threads=threads)


def transcribe(whisper: Whisper, audio, language: str | None = None, prompt: str | None = None):
    """Return (text, language). The VAD filter skips silence, where Whisper tends to invent text."""
    segments, info = whisper.transcribe(
        audio, language=language, initial_prompt=prompt or None, vad_filter=True
    )
    return " ".join(s.text.strip() for s in segments).strip(), info.language


@asynccontextmanager
async def lifespan(_: FastAPI):
    global model
    started = time.perf_counter()
    model = load_model(MODEL, THREADS)
    log.info("model %s loaded in %.1fs", MODEL, time.perf_counter() - started)
    yield


app = FastAPI(title="secondBrain whisper", lifespan=lifespan)


@app.get("/healthz")
def healthz():
    return {"status": "ok", "model": MODEL}


# Plain `def`: FastAPI runs it in a thread, so health checks still answer during a transcription.
@app.post("/v1/audio/transcriptions")
def create_transcription(
    file: UploadFile = File(...),
    language: str | None = Form(None),
    prompt: str | None = Form(None),
):
    if language and language not in LANGUAGES:
        raise HTTPException(400, f"language must be one of: {', '.join(LANGUAGES)}")
    data = file.file.read(MAX_UPLOAD_BYTES + 1)
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(413, "audio file is too large")
    try:
        audio = decode_audio(io.BytesIO(data), sampling_rate=SAMPLE_RATE)
    except (FFmpegError, IndexError) as error:  # IndexError: a valid file with no audio in it
        log.warning("could not decode upload: %s", error)
        raise HTTPException(400, "could not read this file as audio") from error
    if len(audio) == 0:
        raise HTTPException(400, "the audio is empty")

    with busy:
        started = time.perf_counter()
        text, used = transcribe(model, audio, language, prompt)
        took = time.perf_counter() - started
    duration = len(audio) / SAMPLE_RATE
    # Never log the text: transcripts are personal.
    log.info("transcribed %.1fs of audio in %.1fs (%s)", duration, took, used)
    return {
        "text": text,
        "language": used,
        "duration": round(duration, 2),
        "processing_seconds": round(took, 2),
    }
