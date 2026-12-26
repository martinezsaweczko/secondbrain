"""Speech-to-text service: Whisper or Parakeet behind an OpenAI-style transcription endpoint.

The path and form fields follow OpenAI's API so a hosted provider can replace this service
by changing its address.
"""

import ctypes
import gc
import io
import itertools
import logging
import os
import threading
import time
from contextlib import asynccontextmanager

import anyio
import av
import numpy as np
from av.error import FFmpegError
from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from faster_whisper import WhisperModel
from faster_whisper.audio import _ignore_invalid_frames, pad_or_trim
from faster_whisper.feature_extractor import FeatureExtractor

import parakeet

MODEL = os.environ.get("WHISPER_MODEL", "large-v3-turbo")
# What a request can ask for. The first one is loaded at the start.
MODELS = ("whisper", "parakeet")
THREADS = int(os.environ.get("WHISPER_THREADS", "4"))
LANGUAGES = [x.strip() for x in os.environ.get("WHISPER_LANGUAGES", "en,es").split(",") if x.strip()]
MAX_UPLOAD_BYTES = int(os.environ.get("MAX_UPLOAD_MB", "25")) * 1024 * 1024
SAMPLE_RATE = 16000
# A small file can hold hours of silence, so the size limit alone does not bound memory.
MAX_AUDIO_MINUTES = int(os.environ.get("MAX_AUDIO_MINUTES", "60"))
MIN_INPUT_RATE = 8000  # below this one decoded frame could resample into gigabytes

log = logging.getLogger("uvicorn.error")
# Only one model is in memory: two would not fit in the pod's limit.
model: "Whisper | parakeet.Parakeet | None" = None
loaded: str | None = None
# One transcription at a time: a second one would only slow both down on a 4-core node.
busy = threading.Lock()


class Features(FeatureExtractor):
    """The same log-Mel features as upstream, computed a block of frames at a time.

    Upstream transforms the whole recording at once, which for an hour of speech takes about
    2 GB more. Each frame is independent; results differ by rounding only (about 1e-7).
    """

    BLOCK = 6000  # frames: one minute

    def __call__(self, waveform, padding=160, chunk_length=None):
        if chunk_length is not None:
            self.n_samples = chunk_length * self.sampling_rate
            self.nb_max_frames = self.n_samples // self.hop_length
        # one buffer for both paddings: zeros at the end, then mirrored at both ends
        edge = self.n_fft // 2
        buffer = np.zeros(edge + len(waveform) + padding + edge, dtype=np.float32)
        buffer[edge : edge + len(waveform)] = waveform
        if len(waveform) + padding > edge:
            buffer[:edge] = buffer[edge + 1 : 2 * edge + 1][::-1]
            buffer[-edge:] = buffer[-2 * edge - 1 : -edge - 1][::-1]
        else:  # a few samples: NumPy mirrors them more than once
            buffer = np.pad(buffer[edge:-edge], edge, mode="reflect")
        window = np.hanning(self.n_fft + 1)[:-1].astype("float32")

        # one frame per hop; upstream leaves the last one out
        count = (len(buffer) - self.n_fft) // self.hop_length
        frames = np.lib.stride_tricks.sliding_window_view(buffer, self.n_fft)
        frames = frames[:: self.hop_length][:count]
        mel = np.empty((self.mel_filters.shape[0], count), dtype=np.float32)
        for start in range(0, count, self.BLOCK):
            spectrum = np.fft.rfft(frames[start : start + self.BLOCK] * window).astype("complex64")
            magnitudes = np.asfortranarray(np.abs(spectrum.T) ** 2)
            mel[:, start : start + len(spectrum)] = self.mel_filters @ magnitudes

        np.log10(np.maximum(mel, 1e-10, out=mel), out=mel)
        np.maximum(mel, mel.max() - 8.0, out=mel)
        mel += 4.0
        mel /= 4.0
        return mel


class Whisper(WhisperModel):
    """faster-whisper, limited to the user's languages and without encoding the start twice.

    Upstream encodes the first 30 seconds to detect the language, discards the result and encodes
    them again to transcribe. Encoding is most of the work on a CPU, so the result is kept here.
    """

    _kept = None  # (features, encoder output) from language detection

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        upstream = self.feature_extractor
        upstream.__class__ = Features  # same settings and filters, only __call__ differs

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


def use(name: str):
    """The model called `name`, in place of the one in memory. Only for the holder of `busy`."""
    global model, loaded
    if loaded != name:
        started = time.perf_counter()
        model = loaded = None  # first: both together would not fit
        gc.collect()
        try:
            ctypes.CDLL(None).malloc_trim(0)  # hand the memory back before asking for more
        except AttributeError:
            pass  # not glibc
        model = parakeet.Parakeet(THREADS) if name == "parakeet" else load_model(MODEL, THREADS)
        loaded = name
        log.info("model %s loaded in %.1fs", name, time.perf_counter() - started)
    return model


class TooLong(Exception):
    pass


def decode(data: bytes, max_seconds: float) -> np.ndarray:
    """faster_whisper.decode_audio, but it gives up as soon as there is more than `max_seconds`.

    It counts what comes out of the decoder: what the file says about its length is not believed.
    """
    limit = int(max_seconds * SAMPLE_RATE)
    resampler = av.audio.resampler.AudioResampler(format="s16", layout="mono", rate=SAMPLE_RATE)
    pcm = io.BytesIO()
    with av.open(io.BytesIO(data), mode="r", metadata_errors="ignore") as container:
        # None at the end flushes the resampler
        for frame in itertools.chain(_ignore_invalid_frames(container.decode(audio=0)), [None]):
            if frame is not None:
                if frame.sample_rate < MIN_INPUT_RATE:
                    raise ValueError("sample rate too low")
                frame.pts = None  # ignore timestamps, as upstream does
            for piece in resampler.resample(frame):
                pcm.write(piece.to_ndarray())
                if pcm.tell() // 2 > limit:
                    raise TooLong
    del resampler
    gc.collect()  # https://github.com/SYSTRAN/faster-whisper/issues/390
    return np.frombuffer(pcm.getbuffer(), dtype=np.int16).astype(np.float32) / 32768.0


class Abandoned(Exception):
    pass


def transcribe(
    whisper: Whisper,
    audio,
    language: str | None = None,
    prompt: str | None = None,
    abandoned=lambda: False,
):
    """Return (text, language). The VAD filter skips silence, where Whisper tends to invent text.

    Parakeet takes no language or prompt, and does not say which language it heard.
    """
    if isinstance(whisper, parakeet.Parakeet):
        pieces, heard = whisper.pieces(audio), None
    else:
        segments, info = whisper.transcribe(
            audio, language=language, initial_prompt=prompt or None, vad_filter=True
        )
        pieces, heard = (segment.text for segment in segments), info.language
    texts = []
    # pieces are computed as they are asked for, so stopping here stops the work
    for piece in pieces:
        texts.append(piece.strip())
        if abandoned():
            raise Abandoned
    return " ".join(filter(None, texts)), heard


def fetch_ahead():
    """Downloads the other model, so that the first person to choose it does not wait for that."""
    try:
        parakeet.fetch()
    except Exception as error:  # asked for again when somebody needs it
        log.warning("could not download parakeet yet (%s)", type(error).__name__)


@asynccontextmanager
async def lifespan(_: FastAPI):
    use(MODELS[0])
    threading.Thread(target=fetch_ahead, daemon=True).start()
    yield


app = FastAPI(title="secondBrain whisper", lifespan=lifespan)


@app.get("/healthz")
def healthz():
    return {"status": "ok", "model": MODEL, "models": MODELS, "loaded": loaded}


# Plain `def`: FastAPI runs it in a thread, so health checks still answer during a transcription.
@app.post("/v1/audio/transcriptions")
def create_transcription(
    file: UploadFile = File(...),
    language: str | None = Form(None),
    prompt: str | None = Form(None),
    model: str | None = Form(None),
    request: Request = None,
):
    wanted = model or MODELS[0]
    if wanted not in MODELS:
        raise HTTPException(400, f"model must be one of: {', '.join(MODELS)}")
    if language and language not in LANGUAGES:
        raise HTTPException(400, f"language must be one of: {', '.join(LANGUAGES)}")
    data = file.file.read(MAX_UPLOAD_BYTES + 1)
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(413, "audio file is too large")
    # decoding is inside the lock too: one recording at a time is what the memory limit allows.
    # No waiting for it: that time would count against the caller's time limit.
    if not busy.acquire(blocking=False):
        raise HTTPException(503, "busy with another recording", headers={"Retry-After": "15"})

    def gone() -> bool:
        return request is not None and anyio.from_thread.run(request.is_disconnected)

    try:
        try:
            audio = decode(data, MAX_AUDIO_MINUTES * 60)
        except TooLong as error:
            log.warning("refused: longer than %d minutes", MAX_AUDIO_MINUTES)
            message = f"the audio is longer than {MAX_AUDIO_MINUTES} minutes"
            raise HTTPException(400, {"code": "too_long", "message": message}) from error
        # IndexError: a valid file with no audio in it
        except (FFmpegError, IndexError, ValueError) as error:
            log.warning("could not decode upload: %s", error)
            raise HTTPException(400, "could not read this file as audio") from error
        if len(audio) == 0:
            raise HTTPException(400, "the audio is empty")

        try:
            ready = use(wanted)
        except Exception as error:  # no internet for the first download, or a full disk
            log.error("could not load %s (%s)", wanted, type(error).__name__)
            raise HTTPException(503, "model not available", headers={"Retry-After": "15"}) from error
        started = time.perf_counter()
        try:
            text, used = transcribe(ready, audio, language, prompt, gone)
        except Abandoned as error:
            log.info("stopped: the caller has gone")
            raise HTTPException(503, "abandoned") from error
        took = time.perf_counter() - started
    finally:
        busy.release()
    duration = len(audio) / SAMPLE_RATE
    # Never log the text: transcripts are personal.
    log.info("%s: %.1fs of audio in %.1fs (%s)", wanted, duration, took, used or "-")
    return {
        "text": text,
        "language": used,
        "model": wanted,
        "duration": round(duration, 2),
        "processing_seconds": round(took, 2),
    }
