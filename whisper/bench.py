"""Compare Whisper models on every audio file in a folder.

If clip.wav has a clip.txt next to it with the correct text, the word error rate is reported too.
Each model runs in its own process so its peak memory is measured separately.
"""

import argparse
import multiprocessing
import re
import resource
import time
from pathlib import Path

from faster_whisper import decode_audio

from parakeet import Parakeet
from server import SAMPLE_RATE, load_model, transcribe

AUDIO = {".wav", ".mp3", ".m4a", ".mp4", ".webm", ".ogg", ".opus", ".flac", ".aac"}


def words(text: str) -> list[str]:
    return re.sub(r"[^\w\s]", " ", text.lower()).split()


def word_error_rate(expected: str, actual: str) -> float:
    a, b = words(expected), words(actual)
    row = list(range(len(b) + 1))
    for i, x in enumerate(a, 1):
        previous, row[0] = row[0], i
        for j, y in enumerate(b, 1):
            previous, row[j] = row[j], min(row[j] + 1, row[j - 1] + 1, previous + (x != y))
    return row[-1] / max(len(a), 1)


def run(name: str, threads: int, files: list[Path]) -> None:
    started = time.perf_counter()
    whisper = Parakeet(threads) if name == "parakeet" else load_model(name, threads)
    print(f"\n## {name} (ready in {time.perf_counter() - started:.1f}s, including any download)")
    total_audio = total_time = 0.0
    for path in files:
        audio = decode_audio(str(path), sampling_rate=SAMPLE_RATE)
        started = time.perf_counter()
        text, language = transcribe(whisper, audio)
        took = time.perf_counter() - started
        duration = len(audio) / SAMPLE_RATE
        total_audio += duration
        total_time += took
        reference = path.with_suffix(".txt")
        wer = ""
        if reference.exists():
            wer = f", word errors {word_error_rate(reference.read_text(), text):.0%}"
        print(f"- {path.name}: {duration:.1f}s audio, {took:.1f}s to transcribe, {language}{wer}")
        print(f"    {text}")
    peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024
    print(
        f"= {name}: 1 min of audio takes {60 * total_time / max(total_audio, 0.01):.0f}s, "
        f"peak memory {peak:.0f} MB",
        flush=True,
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    parser.add_argument("--models", default="parakeet,large-v3-turbo")
    parser.add_argument("--threads", type=int, default=4, help="an N150 has 4 cores")
    args = parser.parse_args()

    files = sorted(p for p in args.folder.iterdir() if p.suffix.lower() in AUDIO)
    if not files:
        parser.error(f"no audio files in {args.folder}")
    failed = []
    for name in args.models.split(","):
        process = multiprocessing.get_context("spawn").Process(
            target=run, args=(name, args.threads, files)
        )
        process.start()
        process.join()
        if process.exitcode != 0:
            failed.append(f"{name} (exit code {process.exitcode})")
    if failed:
        raise SystemExit("failed: " + ", ".join(failed))


if __name__ == "__main__":
    main()
