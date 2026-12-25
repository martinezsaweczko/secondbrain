# secondBrain

Press a big button, talk, and find the notes in Obsidian. Ask a question and get an answer from the notes already there.

Work in progress: you can record, correct the text and get notes from it. Ask comes next. The design is in `docs/design.md`.

| Folder | What it is |
|---|---|
| `app/` | Web app (SvelteKit, MySQL) |
| `whisper/` | Speech to text, on CPU |
| `sync/` | Keeps a copy of the Obsidian vault |
| `worker/` | Turns a text into notes with Claude, in the vault's inbox |
| `design/` | Approved screens |

## Run it locally

```
podman compose up -d mysql whisper
cd app
cp .env.example .env   # then fill it in
pnpm install
pnpm dev
pnpm transcriber       # in a second terminal
```

Notes need the worker and a Claude API key. `worker/README.md` shows how to try it with an invented vault.

Use pnpm, never npm.

## Release

Every push to `main` is tested. To publish the images and create a GitHub Release, tag a commit on `main` with a [semantic version](https://semver.org):

```
git tag -a v0.2.0 -m "v0.2.0"
git push origin v0.2.0
```

The images are `ghcr.io/martinezsaweczko/secondbrain`, `secondbrain-whisper`, `secondbrain-sync` and `secondbrain-worker`. Obsidian Headless has no open-source licence, so the sync image does not contain it; the container installs it on first start. The worker image does contain Claude Code, which is not open source either: keep that package private.
