"""Run inside the image: python -m unittest test_server (no model is loaded)."""

import io
import struct
import unittest
import wave
from types import SimpleNamespace
from unittest import mock

import av
import numpy as np
from fastapi import HTTPException
from faster_whisper.feature_extractor import FeatureExtractor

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
                    server.create_transcription(upload, None, None)
        self.assertEqual(refused.exception.status_code, 400)
        self.assertEqual(refused.exception.detail["code"], "too_long")
        transcribe.assert_not_called()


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
