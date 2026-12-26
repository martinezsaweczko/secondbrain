"""Run inside the image: python -m unittest test_server (no model is loaded)."""

import io
import socket
import struct
import threading
import time
import unittest
import wave
from types import SimpleNamespace
from unittest import mock

import av
import numpy as np
import uvicorn
from fastapi import HTTPException
from faster_whisper.feature_extractor import FeatureExtractor

import parakeet
import server


def wav(seconds: float, rate: int = 16000) -> bytes:
    """Silence."""
    out = io.BytesIO()
    with wave.open(out, "wb") as file:
        file.setnchannels(1)
        file.setsampwidth(2)
        file.setframerate(rate)
        file.writeframes(b"\0\0" * int(seconds * rate))
    return out.getvalue()


def webm(seconds: int, claimed: float) -> bytes:
    """Silent Opus whose header says it lasts `claimed` seconds."""
    out = io.BytesIO()
    with av.open(out, "w", format="webm") as container:
        stream = container.add_stream("libopus", rate=48000, layout="mono")
        for start in range(0, seconds * 48000, 960):
            frame = av.AudioFrame.from_ndarray(np.zeros((1, 960), np.int16), "s16", "mono")
            frame.sample_rate, frame.pts = 48000, start
            container.mux(stream.encode(frame))
        container.mux(stream.encode(None))
    data = bytearray(out.getvalue())
    at = data.index(b"\x44\x89\x88") + 3  # the Duration element, in milliseconds
    data[at : at + 8] = struct.pack(">d", claimed * 1000)
    return bytes(data)


def ask_for(name):
    upload = SimpleNamespace(file=io.BytesIO(wav(1)))
    return server.create_transcription(upload, None, None, name)


class Decoding(unittest.TestCase):
    def test_reads_up_to_the_limit(self):
        self.assertEqual(len(server.decode(wav(10), 10)), 10 * server.SAMPLE_RATE)

    def test_stops_above_the_limit_whatever_the_header_says(self):
        for data in (wav(11), wav(11, rate=48000), webm(11, claimed=1)):
            with self.assertRaises(server.TooLong):
                server.decode(data, 10)

    def test_refuses_a_rate_that_would_blow_up_when_resampled(self):
        with self.assertRaises(ValueError):
            server.decode(wav(100, rate=100), 10)

    def test_answers_400_with_a_code_and_transcribes_nothing(self):
        upload = SimpleNamespace(file=io.BytesIO(wav(61)))
        with mock.patch.object(server, "MAX_AUDIO_MINUTES", 1):
            with mock.patch.object(server, "transcribe") as transcribe:
                with self.assertRaises(HTTPException) as refused:
                    server.create_transcription(upload, None, None, None)
        self.assertEqual(refused.exception.status_code, 400)
        self.assertEqual(refused.exception.detail["code"], "too_long")
        transcribe.assert_not_called()


class OneAtATime(unittest.TestCase):
    def test_answers_503_at_once_while_busy(self):
        statuses = []

        def ask():
            try:
                ask_for(None)
            except HTTPException as refused:
                statuses.append(refused.status_code)

        with mock.patch.object(server, "transcribe", return_value=("", "en")):
            with server.busy:
                thread = threading.Thread(target=ask, daemon=True)
                thread.start()
                thread.join(5)
                self.assertEqual(statuses, [503])

    def test_stops_between_segments_when_the_caller_hangs_up(self):
        computed, started, hung_up = [], threading.Event(), threading.Event()

        def segments():
            for _ in range(100):
                computed.append(1)
                started.set()
                hung_up.wait(5)
                time.sleep(0.05)
                yield SimpleNamespace(text="x")

        model = SimpleNamespace(
            transcribe=lambda *_, **__: (segments(), SimpleNamespace(language="en"))
        )
        listener = socket.create_server(("127.0.0.1", 0))
        web = uvicorn.Server(uvicorn.Config(server.app, lifespan="off", log_level="critical"))
        thread = threading.Thread(target=web.run, kwargs={"sockets": [listener]}, daemon=True)
        body = (
            b'--b\r\nContent-Disposition: form-data; name="file"; filename="a.wav"\r\n\r\n'
            + wav(1)
            + b"\r\n--b--\r\n"
        )
        with mock.patch.multiple(server, model=model, loaded="whisper"):
            thread.start()
            try:
                with socket.create_connection(listener.getsockname()) as client:
                    client.sendall(
                        b"POST /v1/audio/transcriptions HTTP/1.1\r\nHost: x\r\n"
                        b"Content-Type: multipart/form-data; boundary=b\r\n"
                        b"Content-Length: %d\r\n\r\n" % len(body) + body
                    )
                    self.assertTrue(started.wait(10))
                time.sleep(0.5)  # the server notices the closed connection
                hung_up.set()
                self.assertTrue(server.busy.acquire(timeout=20))
                server.busy.release()
                self.assertLess(len(computed), 5)
            finally:
                hung_up.set()
                web.should_exit = True
                thread.join(10)


class Models(unittest.TestCase):
    def setUp(self):
        self.loads = []

        def loader(name):
            def load(*_):
                self.assertIsNone(server.model, "the old model must be gone first")
                self.loads.append(name)
                return SimpleNamespace(name=name)

            return load

        for patch in (
            mock.patch.multiple(
                server, model=None, loaded=None, load_model=loader("whisper"),
                transcribe=lambda ready, *_: (ready.name, None),
            ),
            mock.patch.object(server.parakeet, "Parakeet", loader("parakeet")),
        ):
            patch.start()
            self.addCleanup(patch.stop)

    def test_loads_what_is_asked_for_and_only_when_it_changes(self):
        for name, used in ((None, "whisper"), ("whisper", "whisper"), ("parakeet", "parakeet"),
                           ("parakeet", "parakeet"), (None, "whisper")):
            answer = ask_for(name)
            self.assertEqual((answer["text"], answer["model"]), (used, used))
        self.assertEqual(self.loads, ["whisper", "parakeet", "whisper"])

    def test_refuses_an_unknown_model(self):
        with self.assertRaises(HTTPException) as refused:
            ask_for("../../etc")
        self.assertEqual((refused.exception.status_code, self.loads), (400, []))

    def test_a_model_that_does_not_load_blocks_nothing_else(self):
        ask_for("whisper")
        with mock.patch.object(server.parakeet, "Parakeet", side_effect=OSError("no network")):
            with self.assertRaises(HTTPException) as refused:
                ask_for("parakeet")
        self.assertEqual(refused.exception.status_code, 503)
        self.assertEqual(ask_for("whisper")["model"], "whisper")


class ParakeetPieces(unittest.TestCase):
    def test_joins_the_pieces_and_stops_between_them(self):
        heard = parakeet.Parakeet.__new__(parakeet.Parakeet)
        heard._asr = SimpleNamespace(recognize=mock.Mock(side_effect=[" Hola.", "", "Hello. "]))
        cuts = [{"start": 0, "end": 9}, {"start": 9, "end": 12}, {"start": 12, "end": 20}]
        with mock.patch.object(parakeet, "get_speech_timestamps", return_value=cuts):
            self.assertEqual(server.transcribe(heard, np.zeros(20)), ("Hola. Hello.", None))
            heard._asr.recognize = mock.Mock(return_value="x")
            with self.assertRaises(server.Abandoned):
                server.transcribe(heard, np.zeros(20), abandoned=lambda: True)
        heard._asr.recognize.assert_called_once()


class BlockedFeatures(unittest.TestCase):
    def test_match_upstream_to_rounding(self):
        upstream = FeatureExtractor(feature_size=128)
        ours = server.Features(feature_size=128)
        noise = np.random.default_rng(1).standard_normal(16000 * 150).astype(np.float32)
        for length in (50, 400, 16000, 960_000, 960_001, len(noise)):
            want, got = upstream(noise[:length] * 0.1), ours(noise[:length] * 0.1)
            self.assertEqual(want.shape, got.shape)
            np.testing.assert_allclose(got, want, atol=1e-5)


if __name__ == "__main__":
    unittest.main()
