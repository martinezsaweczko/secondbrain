# secondBrain

Press a big button, talk, and find the notes in Obsidian. Ask a question and get an answer from the notes already there.

Work in progress: sign-in, the admin page, transcription and the vault download work. Recording is being built; notes and Ask come next. The design is in `docs/design.md`.

| Folder | What it is |
|---|---|
| `app/` | Web app (SvelteKit, MySQL) |
| `whisper/` | Speech to text, on CPU |
| `sync/` | Keeps a copy of the Obsidian vault |
| `worker/` | Skills that turn a transcript into notes |
| `design/` | Approved screens |

## Run it locally

```
podman compose up -d mysql
cd app
cp .env.example .env   # then fill it in
pnpm install
pnpm dev
```

Use pnpm, never npm.

## Release

Every push to `main` is tested. To publish the images and create a GitHub Release, tag a commit on `main` with a [semantic version](https://semver.org):

```
git tag -a v0.2.0 -m "v0.2.0"
git push origin v0.2.0
```

The images are private: `ghcr.io/martinezsaweczko/secondbrain`, `secondbrain-whisper` and `secondbrain-sync`. Keep `secondbrain-sync` private, because Obsidian Headless has no open-source licence.
