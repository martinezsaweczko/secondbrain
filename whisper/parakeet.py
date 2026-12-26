"""NVIDIA's Parakeet v3 on ONNX Runtime: several times faster than Whisper on a CPU.

It covers 25 European languages and finds the language itself, but one piece of audio comes out in
one language. So the recording is cut at its pauses, which also bounds the memory.
"""

import gc

import onnx_asr
import onnxruntime
from faster_whisper.vad import VadOptions, get_speech_timestamps
from huggingface_hub import snapshot_download

REPO = "istupakov/parakeet-tdt-0.6b-v3-onnx"
REVISION = "14bad591109f9512ad41f964d38c55b3c5d4a67e"
FILES = ["config.json", "vocab.txt", "nemo128.onnx", "*.int8.onnx"]
SAMPLE_RATE = 16000
CUTS = VadOptions(min_silence_duration_ms=600, max_speech_duration_s=20, speech_pad_ms=300)


def fetch() -> str:
    """The folder with the model, downloaded the first time (0.7 GB)."""
    wanted = {"revision": REVISION, "allow_patterns": FILES}
    return snapshot_download(REPO, **wanted)


class Parakeet:
    def __init__(self, threads: int):
        options = onnxruntime.SessionOptions()
        options.intra_op_num_threads = threads
        # the arena would keep the memory of the longest piece for good
        options.enable_cpu_mem_arena = False
        self._asr = onnx_asr.load_model(
            "nemo-parakeet-tdt-0.6b-v3",
            fetch(),
            quantization="int8",
            sess_options=options,
            providers=["CPUExecutionProvider"],
        )

    def pieces(self, audio):
        """The text of each piece, computed as it is asked for."""
        for cut in get_speech_timestamps(audio, CUTS):
            yield self._asr.recognize(audio[cut["start"] : cut["end"]], sample_rate=SAMPLE_RATE)
        gc.collect()
