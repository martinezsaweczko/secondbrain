# secondBrain

Personal web app: tap a big button, record voice, transcribe it with Whisper, then Claude with skills turns the transcript into notes in the user's Obsidian vault.

Status: the Whisper service in `whisper/` works. `app/` has sign-in, the admin panel, recording, transcript review, notes, Ask and History; `worker/` writes the notes and answers the questions. Read `docs/design.md` before designing or building anything.

## Fixed requirements (from the user)

- Svelte web app with Google sign-in, like the sibling repos. It should feel like a native app on iPhone.
- One user today, possibly more later. An admin panel lets the admin allow or block each person, like `newspaper`.
- No vault folders are blocked now. The app needs a setting to block folders later.
- Use pnpm, never npm. The version is pinned in `app/package.json`; keep it at 12.10 or later, because earlier 12.x versions have a critical security flaw.
- Everything runs in containers and is deployed to the user's own Kubernetes cluster. Nothing may depend on a desktop app or a host install.
- Cluster nodes are Intel N150 (amd64) with no GPU. Whisper runs on CPU.
- Images are published to GitHub (GHCR). Recordings are stored on CephFS in the cluster.
- An API gateway with a public load balancer already exists. Do not design a new ingress.
- The Obsidian vault already exists and syncs with the paid Obsidian Sync service.
- Two main features: **save** (voice becomes notes) and **ask** (answer questions from what is already in the vault, summarising if needed).
- The user speaks English and Spanish only.

## Interface work

- `design/DESIGN.md` is the source of truth for the look; `design/mockup.html` shows every screen.
- Use the same skills as `newspaper`, in `/home/david/Externo/newspaper/.claude/skills/`: `design-taste-frontend` (follow its `references/app-screens.md`) and `web-design-guidelines`.

## Git and releases

- **Public** repository: `martinezsaweczko/secondbrain`, branch `main`. Never commit credentials, transcripts, notes or new details of the home network. Conventional commit messages (`feat:`, `fix:`, `docs:`).
- Every pull request and every push to `main` tests, builds and checks the images, and scans them: a high or critical vulnerability that has a fix stops the run (`scripts/scan-image.sh`). Base images are pinned by digest; Dependabot proposes updates weekly and `.github/workflows/scan.yml` scans the published images again every Monday. A `vX.Y.Z` tag on `main` publishes those same images to GHCR and creates the release, if that run passed (`.github/workflows/pipeline.yml`). Do not push to `main` again while a release waits for its run: that cancels it. Flux deploys from `/home/david/Externo/k8s-homelab-gitops`.

## Safety rules

- Never write to the real vault in tests. Use a throwaway folder. The only exception is reading: the `sync` container may download the real vault (`David Notes`) in `pull-only` mode.
- In production, two-way sync (`SYNC_MODE=bidirectional`) is approved by the user (2026-12-25). On 2026-12-26 the user also approved new notes in any existing folder, chosen by Claude after the vault's `CLAUDE.md`. On 2026-12-27 the user approved creating daily notes and adding text at the end of existing ones; Undo takes out only that text. They are in the folder of their month, `daily-notes/YYYY/YYYY-MM/YYYY-MM-DD.md`, and only that path counts as a daily note (2026-12-28); the worker may make the folder of a new month or year for one. On 2026-12-29 the user approved folders that the vault's owner opens for changes in Settings (first `holidays/`): there the worker may replace a note by a new text of it, with Undo putting the old one back, and make missing folders. The guards in `sync/` stay: all other existing notes are never changed, and no note is moved or deleted, and outside `inbox/` only notes, additions and changes that the worker itself wrote down may leave or be undone. Do not loosen them further, or use that mode in tests against the real vault, without the user's explicit approval. `pull-only` stays the default everywhere.
- Obsidian passwords pass through the web app to the sync container and are never stored or logged. `SYNC_KEY` belongs to these two containers only, never to the worker.
- Never mount or edit `/home/david/Documents/David Notes`; the desktop app syncs it.
- Never commit credentials. They go in Kubernetes Secrets.
