# Whisper service

Turns a recording into text, on CPU. Accepts what phones record (MP4/AAC, WebM/Opus) and other common formats.

## Run it

From the project folder:

```
podman compose up -d --build
curl -F file=@recording.m4a http://localhost:8000/v1/audio/transcriptions
podman compose down
```

The first start downloads the model (about 1.6 GB) into a volume.

| Setting | Default | Meaning |
|---|---|---|
| `WHISPER_MODEL` | `large-v3-turbo` | Any faster-whisper model name |
| `WHISPER_THREADS` | `4` | CPU threads |
| `WHISPER_LANGUAGES` | `en,es` | Languages it may detect |
| `MAX_UPLOAD_MB` | `25` | Largest accepted file |
| `MAX_AUDIO_MINUTES` | `60` | Longest accepted audio, counted while decoding. Longer gets a 400. Give the app the same value |

It has no login of its own, so it must never be reachable from outside the cluster.

## Compare models

Put recordings in `samples/` (ignored by Git). To measure accuracy, add the correct text next to each one, for example `note.m4a` and `note.txt`.

```
podman run --rm --cpus 4 -v secondbrain-whisper-models:/models -v ./samples:/samples:ro \
  localhost/secondbrain-whisper python bench.py /samples
```

Add `--models large-v3-turbo` to test only one.

## Results so far

2026-12-25, on the development laptop (i7-8550U, 4 threads), with public samples of people reading aloud. **Not yet measured on an N150.**

| Model | Errors: English | Errors: Spanish | Errors: mixed | Peak memory |
|---|---|---|---|---|
| small | 9% | 6% | 24% | 0.9 GB |
| medium | 12% | 3% | 67% | 2.3 GB |
| **large-v3-turbo** | 10% | 3% | **2%** | 2.1 GB |

- `large-v3-turbo` takes about 28 s per minute of audio. When a recording mixes languages, `small` and `medium` translate or drop parts of it.
- This is one clip of 31 to 47 seconds per column, so small differences mean nothing. Every model heard "Javanese" as "Japanese", and "U.N." written as "UN" also counts as an error, so the English figures look worse than they read.
- `small` and `medium` were timed before the double-encoding fix in `server.py` (15 s and 39 s per minute of audio), so those times are not comparable.
