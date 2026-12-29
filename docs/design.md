# secondBrain design

Last updated: 2026-12-25. Items marked **(proposed)** are Claude's suggestions that the user has not confirmed.

## Ask flow

Required by the user: ask about anything already in the vault and get an answer, summarised if needed. Built on 2026-12-26.

1. The user switches the main screen from Save to Ask, then speaks or types a question.
2. Whisper transcribes a spoken question. It goes straight to Claude, without the review step.
3. Claude searches the vault copy, reads the relevant notes and answers in the language of the question. The text is shown as it grows, but most of the 5 to 16 seconds is searching, and the answer then comes almost at once.
4. The answer lists the notes it used, with links that open them in Obsidian. If the vault has no answer, it says so instead of guessing.

- Ask has read-only tools and a private copy of the vault for each question: it cannot write to the vault or browse the web.
- Claude cites a note by its path. The worker accepts only notes that were really opened for this question, turns the paths into numbers and picks the excerpt from the note's own words. An answer without a valid source is not shown as one.
- Start with text search over the Markdown files. Search in both English and Spanish, because the question and the note may be in different languages. Add a semantic (embedding) index only if text search misses too much.
- Ask is interactive, so it must not wait behind Save jobs. Questions have a queue of their own in MySQL (`questions`), which the worker looks at every half second in a loop beside the notes. The answer is written there as it grows, and the page reads it from there. This replaced the idea of an internal endpoint: no new network opening and no new key, and a question survives a restart.
- A spoken question is a recording with `purpose` `question`. Once it is text it becomes a row in `questions` with the same id, and its audio is deleted. The transcriber takes questions before notes. A spoken question of more than 4,000 characters was meant as a note, so it waits for review like any recording instead of being cut.
- Questions have daily limits of their own (60 questions or $3 in 24 hours), so that they cannot keep notes from being written. Spending is kept when a question is deleted.
- The blocked-folders setting applies to Ask as well.

## History and notifications

**Order of work (user, 2026-12-26):** metrics with a Grafana dashboard, then Ask and History. Also on the list: check whether CI/CD can be made faster, without dropping any test or check. Phone notifications are dropped for now: the user sees no real benefit. What is said about them below is kept in case that changes.

Decided by the user on 2026-12-25:

- The app keeps past questions and answers. The user chooses how long; the default is 6 months.
- The phone gets a notification when a transcript is ready to check.
- Deleting a recording from History also removes Undo for its notes. The confirmation says so. The notes stay in Obsidian.
- Recordings waiting for review are never deleted automatically.

Details, built on 2026-12-26 except notifications:

- Choices: 1 month, 3 months, 6 months, 1 year, forever. The transcriber deletes what is older, every hour. Shortening the period asks for confirmation, because it deletes at once. Single entries and the whole history can also be deleted by hand.
- The same period applies to transcripts and the list of past recordings. It never touches notes in Obsidian.
- An entry's age counts from when it was finished. Only finished entries are in History and only they are deleted: never a recording that waits for review or for its notes, nor one whose notes failed. A text that never became notes is listed, but goes only by hand: it is the only copy. Of a deleted recording only its ids stay, so that the phone cannot upload it again.
- Notifications use Web Push, which on iPhone only works once the app is on the home screen. The text says only that a transcript is ready, never what it contains, because it can appear on a locked screen.
- The app always opens in Save. Undo is available until a created note has been edited in Obsidian.

## Users and admin panel

Required by the user: an admin panel with a button to allow or block each person, like `newspaper`. The details below are **(proposed)**.

- Reuse `newspaper`'s model: `ADMIN_EMAILS` makes the owner an approved admin. Everyone else starts as `pending` and can do nothing until approved. The admin can block them later.
- Approval only grants use of the app. It never grants access to another person's vault.
- Every recording, transcript, job and setting belongs to a user, and every query filters by that user. Build this in from the start.
- Each user connects their own vault. Without one, Save and Ask are unavailable. Only the owner's vault is supported at first.
- Later, each vault gets its own vault pod, volume and Obsidian login, so vaults stay isolated.

## iPhone (proposed)

1. Build the web app as an installable PWA: home-screen icon, full screen, no browser bars.
2. Add an Apple Shortcut that records audio and uploads it with a personal, revocable token, so recording can start without opening the app.
3. Consider a native wrapper (Capacitor) only if recording with the screen locked or widgets become essential.

## Save flow

1. **Record:** one screen with a big button, a timer and recent recordings. Audio stays on the phone until the upload succeeds.
2. **Transcribe:** the speech model the person chose turns the audio into text. The user can correct it before sending it on, or have the other model transcribe it too and compare.
3. **Write notes:** Claude uses the vault's skills plus a new `voice-to-notes` skill to choose a template, tags and links.
4. **Review:** the app shows which notes were created, with undo.

Recording states: `uploaded -> transcribing -> review -> approved`, or `failed`. Notes of an approved text have their own: `queued -> writing -> done / failed`, then `undoing -> undone`.

The queues are MySQL tables. Transcription runs in a `transcriber` process: the app's own image with a different start command, because it does not need the vault. Notes have a table of their own, `note_jobs`, and the `worker` image. A job row exists only when the vault's owner pressed "Create notes", so texts approved earlier, and other people's, are never picked up.

### Speech models

Asked for by the user on 2026-12-26. Two models: Fast (`parakeet`) and Whisper (`whisper`, the default). Each person chooses in Settings; spoken questions use the same choice.

- The transcriber sends the id in the `model` field, before the file. The service answers with the model it used, which is kept in `recordings.heard_by` and shown with the text. A service from before the choice sends none: then no name is shown.
- **Transcribe again**, on the review screen while the audio is there, queues the recording for the other model (`wanted_model`). The text on the screen, with its corrections, is kept in `previous_transcript` and `previous_by`. It counts for the limit of 50 waiting recordings.
- With two texts the review switches between them at once, each with its own corrections. It does not offer a third transcription.
- If the second attempt finally fails or hears nothing, the recording returns to the review with the earlier text and says why. It never becomes `failed`. The person can also stop it and take the earlier text back, which matters while the speech service is down.
- A decision carries the version of the text it was made on (`updated_at`). A second tap does nothing, and an old tab is refused without losing what was typed in it.
- Approving keeps only the approved text. Discarding and deleting from History erase both.

## Containers (proposed)

```
Phone --HTTPS--> API gateway --> web (Svelte) --> MySQL (transcripts + jobs)
                                                    ^
                                                    | picks up jobs
                              +---------------------+----------+
             whisper <--------| vault pod (always exactly 1)   |
                              |  worker: Claude + skills       |--> Claude API
                              |  sync: Obsidian Headless       |--> Obsidian Sync
                              |  shared volume: vault copy     |
                              +--------------------------------+
```

| Part | Image | Storage |
|---|---|---|
| web | Ours, based on `newspaper`'s Containerfile | Recordings volume (CephFS) |
| whisper | `faster-whisper` server | Volume for the model |
| worker | Ours: Node + Claude agent | Shared vault volume, and its own `/state` volume for Claude Code (1 GB). The text comes from MySQL, so no recordings volume |
| sync | Ours: Node + Obsidian Headless | Vault volume + login data |
| MySQL | The user's existing server, `mysql.martinez-saweczko.es` | Already managed by the user |

- The vault pod has one replica and uses the `Recreate` strategy, so two copies never edit the vault at once.
- Recordings are stored as files on CephFS (user decision, 2026-12-25), on a `ReadWriteMany` volume that `web` writes and the worker reads. MySQL keeps only the path and the job. File names are random IDs under a folder per user.
- Each recording is deleted once its transcript is approved (user decision, 2026-12-25). Discarding a transcript deletes its recording too **(proposed)**.
- **(proposed)** The Whisper model and the vault copy can also live on CephFS. The vault still has exactly one pod writing to it. For MySQL's own data, prefer Ceph block storage (RBD) if the cluster offers it.
- Production database: `secondbrain` on the existing MySQL 8.4 server, user `secondbrain` with only `SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, DROP, INDEX, REFERENCES` on that database. No TLS for now (user decision, 2026-12-25), so `DATABASE_URL` needs `?allowPublicKeyRetrieval=true` and the traffic must stay on the private network. To add TLS later: `ALTER USER ... REQUIRE SSL` and an `ssl` option in `DATABASE_URL`.
- Deployment: Flux, from `/home/david/Externo/k8s-homelab-gitops` (user, 2026-12-25). Copy `cluster/apps/homelab/mentorium-studio/` (public host, private image, SOPS secrets). Points to watch:
  - The public gateway needs a certificate, its entry in `gateway-public.yaml`, and an HTTP redirect.
  - Envoy ends requests after 15 s by default, so set `timeouts.request` for uploads and answers. Add a request limit per visitor.
  - `apps` uses `wait: true`, so a pod that never becomes ready holds up updates to every app.
  - `.sops.yaml` and `cluster/.sops.yaml` have different recipients. Check which one the cluster uses before encrypting.
  - No backups were found in the repo.
- Only `web` is reachable from outside the cluster, at `https://secondbrain.martinez-saweczko.es` (user decision, 2026-12-25), through the existing API gateway.
- GitHub Actions builds amd64 images and pushes them to GHCR, as `newspaper` does (confirmed by the user, 2026-12-25). If the images are private, the cluster needs an image pull secret.

## Notes worker

Built in `worker/`; see `worker/README.md`.

- Claude never touches the vault. It works in a private copy without hidden folders, blocked folders and links. Code checks what it wrote and publishes it.
- The notes are stored in MySQL before the first file is written. A retry continues with them, so a crash neither duplicates nor loses a note.
- A note appears whole or not at all (hard link), and never replaces a file. If the name is taken, it becomes `name-2.md`. A name that any note ever had is not used again (`note_names`, hashes only): after Undo, Obsidian Sync may still know the old note, and `guard.mjs` would refuse the new one as an older copy. After restoring an older database, some notes can get such a `-2` name, or be written again beside the first; that is harmless.
- Undo runs in the worker and removes a note only if its hash is unchanged.
- Claude Code reads files that a prompt mentions (`@/etc/passwd`) before any hook is asked. It only looks at the last block of a message, so that block is a fixed sentence and the transcript comes before it; mentions are also turned off by a setting. Tests check what the API receives. Look at this again when updating the SDK.
- Notes that would load or run something in Obsidian are refused: web images, HTML, code blocks other than text, JSON, YAML and CSV, and links other than `[[notes]]`, http, https and mailto. A clipping could otherwise make a note that sends data out when it is opened.
- `VAULT_OWNER_EMAIL` (web and worker) names the one person the vault belongs to. Other people's texts stay texts, and the app says so.
- `BLOCKED_FOLDERS` (worker) hides folders from every tool. Notes elsewhere that mention a blocked folder are still readable.
- `VAULT_NAME` (web) turns on "Open in Obsidian". Set it only once sync is two-way.
- A vault without notes is an empty or wrong volume: the worker does nothing with it, and waits.
- All runs of 24 hours together are limited (`NOTES_MAX_DAILY_RUNS` 40, `NOTES_MAX_DAILY_COST_USD` 5). A run is recorded before it starts; one of unknown cost counts as the most it may cost. An attempt that was interrupted after Claude started counts as well, so restarts cannot repeat it for ever. At the limit, texts wait and the app says so.
- Cost, duration and tokens of each run are in `note_runs`. MySQL also keeps the text of each created note.
- **`pull-only` sync does not send new notes to Obsidian.** They stay in the server's copy. Reaching the real vault needs `bidirectional`, which the user chose for daily use (2026-12-25).
- Claude Code and the Agent SDK have no open-source licence, so the public image does not contain them. The worker installs the locked version into `/state/program` on first start and is not ready until then. It needs npm (`registry.npmjs.org`) for that. `/state` is not shared with `sync`, whose `/state` holds the Obsidian login.
- The worker must run as user 10001, like `sync`, with one replica.

## Vault sync

Checked on 2026-12-25 in Obsidian's documentation and in the source of `obsidian-headless` 0.0.14. The container is built in `sync/`; `entrypoint.sh` sets and confirms `SYNC_MODE` (default `pull-only`) before every sync. Two-way sync (`bidirectional`) is guarded; see below. Run with the user's login on 2026-12-25 in `pull-only` mode; the login survived into a new container.

- The user has Sync Standard, which has room for only this vault, so tests use the real vault (`David Notes`) in `pull-only` mode. This is the one exception to the throwaway-vault rule.
- The `sync` container runs `ob sync --continuous` and keeps a normal folder of Markdown files on the vault volume. The worker reads and writes that folder.
- One-time setup by the user: `ob login`, then `ob sync-setup --vault <name> --path <folder> --device-name secondBrain`. It asks for the encryption password if the vault is end-to-end encrypted.
- State lives in `$XDG_CONFIG_HOME/obsidian-headless` and must be on a persistent volume. The package also reads a login token from `OBSIDIAN_AUTH_TOKEN`, which belongs in a Kubernetes Secret.
- **Hidden folders do not sync.** The vault's `.claude/skills/` never reaches the server, so the skills must come another way. **(proposed)** Ship them in the worker image. The vault's root `CLAUDE.md` and `templates/` do sync and still apply. A `.git` folder in the server's copy stays on the server.
- The program's default on a conflict is to merge, which can silently drop one side. The container sets `conflict` instead: the remote version keeps the name and the other becomes "(Conflicted copy ...)". Creating only new notes in `inbox/` avoids almost all of them.
- Useful modes: `pull-only` and `mirror-remote`. `pull-only` can never change the real vault. The user chose `bidirectional` for daily use (2026-12-25); it must be set explicitly.
- Do not run it on a computer that also syncs the same vault with the desktop app.
- It is an open beta with version 0.0.x and no open-source licence, so pin the version. The public image does not contain it; the container installs it into `/state` on first start.

### Connecting Obsidian from the web app

Asked for by the user on 2026-12-26, so that nobody needs a terminal in the cluster. There the container runs `serve` (`sync/server.mjs`), which keeps `run` going, tries again when it stops, and answers the page Settings > Obsidian connection. `setup` by hand still works.

- The login goes from the browser through the web app to the sync container, which gives it to Obsidian Headless on stdin. It is never stored, logged or put on a command line. The container keeps what a login by hand leaves there too: the login token and the vault's key.
- What the web app sends is encrypted and signed with `SYNC_KEY` (`seal.mjs`, `seal.ts`), are good for a minute and only once. The answers are plain and hold no secrets. Only these two containers have the key. The worker, in the same pod, must not get it. A NetworkPolicy lets only the web app reach port 3001.
- The page is for admins, and changes need a sign-in with Google less than 10 minutes old. Google may offer the account without asking for its password, so this protects against a stolen session cookie, not against someone who holds an unlocked phone.
- What remains: somebody who controls the web app can read the login while it is typed.
- The vault folder belongs to the first vault it was connected to. Another one, even of the same name, is refused: it would be mixed with the first and could get its notes. To change vaults, empty both volumes.
- Connecting again resets excluded folders and file types in the program's settings. Before blocking folders that way, set them in `apply_mode`.
- Disconnecting always deletes the login here. If Obsidian did not answer, it may still count the session as open.
- Disconnecting ends the login but keeps the vault's key and the list of synced files. Without that list, notes deleted elsewhere would come back.

### Two-way sync

What the program does without guards, seen by running 0.0.14 against a local stand-in for the server:

| Situation | Result on every device |
|---|---|
| Vault empty, not mounted or partly restored; state kept | Every missing file is deleted |
| Older copy of the vault restored; state kept | Newer notes are replaced by the old ones |
| State lost; vault kept | Notes deleted elsewhere come back; the newer date wins, with no conflict copy |
| Both lost | Safe: a new download |
| Differences made during `pull-only` | All are sent on the first two-way start |
| Killed while writing an update | The cut-off file is sent |
| Connection lost during a conflict | The local version replaces the remote one |
| Volume gives read errors | Safe: it stops, or sends nothing |

The server's copy only has to send new notes, so that is all it may do. Since 2026-12-26 they may be in any folder that exists (user decision). The worker writes the hash of each note to `.secondbrain/created` in the vault (hidden, so it does not sync) before the note appears. That is how the sync tells its notes from the user's:

1. `gate.mjs` is loaded into the program and sees each message before it leaves. Changes and deletions outside `inbox/` end the program, and so do more than `SYNC_MAX_DELETES` (20) deletions in an hour or a message it does not understand. The deletions are counted in `/state/deletions.json`, so a restart does not reset them. If that file is damaged, no deletion leaves until someone removes it. Elsewhere only three things are allowed: creating an empty folder; a new `.md` file whose hash is recorded and whose name Obsidian Sync does not have; and deleting a file that Undo took out, if Obsidian Sync still has that very text. Undo writes hash and place to `.secondbrain/undone` first. No file is deleted anywhere while a newer version of it waits to be downloaded. In every other mode, and for `ob` started by hand, nothing may leave.
2. `guard.mjs check` runs before a two-way start. It compares every file with the program's own list and refuses if one is missing, changed or unknown. In `inbox/`, new files and up to `SYNC_MAX_DELETES` missing ones are fine. This also catches a wrong volume, so there is no separate marker file. Outside `inbox/`, the same goes for new notes with a recorded hash and missing ones that Undo took out.
3. A download-only pass runs first and repairs files cut off by a crash. The check runs again after it.
4. `/state/backups` gets a copy of the vault before the first two-way start of each day (`SYNC_BACKUPS`, 3 kept, 0 turns it off). Hidden files are not in it.

Known and accepted, because no note is lost: if the user and Claude make a note of the same name in the same folder at the same moment, and the download of the user's fails too, the sync refuses until someone removes Claude's copy by hand. Without the failure, the user's note may take the place of Claude's, whose text stays in the app. If the program's state is lost and the vault is not, Claude's notes that were deleted elsewhere come back. `lost+found`, which the volume's disk makes, is excluded from the sync.

#### Daily notes

Since 2026-12-27 the worker may create the note of a day and add text at the end of one that exists (user decision), when the speaker asks for it. The note of a day is in the folder of its month, `daily-notes/YYYY/YYYY-MM/YYYY-MM-DD.md`, as the vault has them (since 2026-12-28; before, the code took them to be right in `daily-notes/`, where the vault has none, so nothing could be added). No other place in `daily-notes/` takes a note, and `sync/rules.mjs` knows a daily note by that same path.

- Claude never opens the note for writing. It writes the text to add to `YYYY-MM-DD.add.md` next to the note in its private copy, and `vault.ts` puts that at the end of the real note, which it replaces in one step after looking at it again. It waits until the note has not changed for 2 seconds, because Obsidian Headless writes in place.
- Each change is written to `.secondbrain/added` first: hash after, hash before, path. `gate.mjs` and `guard.mjs` let a changed daily note pass only if these steps lead from it back to what Obsidian Sync has. An older copy, or text on top of another version, does not pass.
- Undo takes out the added text if it is there once and unchanged, whatever else was written in the note since.
- In the download-only pass, Obsidian Headless replaces a local file that has a newer version elsewhere without keeping it. So `guard.mjs keep` puts daily notes with unsent text in `/state/unsent` first, and `restore` brings back a replaced one as "(Conflicted copy secondBrain ...)". While two-way sync runs, the program makes such a copy itself.
- The first note of a month or of a year makes its folder, in the copy and then in the vault. The only other folders ever made are in the folders open for changes.
- Without a `daily-notes/` folder, the text becomes `inbox/YYYY-MM-DD-daily-note.md`.
- Left open: with `pull-only` for daily use, added text is lost from the server's copy when the note changes elsewhere (it stays in the app). And if the sync writes the note in the instant between the last look and the replacement, the sync refuses until someone looks; Obsidian still has the newer text.

#### Folders open for changes

Since 2026-12-29 the vault's owner can name folders in which the app may do more (user decision; asked for holiday checklists in `holidays/`). The list is in Settings, stored with the user (`users.editable_folders`), empty by default, and changing it needs a sign-in less than 10 minutes old. `templates/`, `daily-notes/` and hidden folders cannot be on it. In a listed folder and the folders in it:

- **A note that exists may get a new text.** Claude reads it in its private copy, where it is writable, and writes it whole. The gate keeps what it held before; `notes.ts` makes an `edit` of it, with the old text and its hash. `vault.change` replaces the real note in one step, as for a daily note, and only if it still is what Claude read; otherwise the note is `skipped` and its new text stays in the app. Undo (`vault.restore`) puts the old text back if the note still is what was written, and keeps it otherwise.
- **A folder that is missing is made** for a new note, the listed folder itself included, named in lowercase with hyphens. Everywhere else a new note still needs a folder that exists.
- Each change is written to `.secondbrain/added` first, as `edit` or `unedit` with hash after, hash before and path. The sync lets a changed note outside `inbox/` pass only if such steps lead from it back to what Obsidian Sync has, so an older copy does not pass, with one exception that daily notes have too: after Undo both directions are written down, so a copy that holds the text from before the change passes as well. A step counts only for a Markdown note that is not hidden, a template or in `daily-notes/`, and `add`, `cut` and `new` count only for the note of a day.
- **The sync does not know the list.** It has no database, and the worker has no way to tell it but the vault. So the list is held by the worker alone (gate, copy, `vault.change`), and the sync holds what it can check: that every change of an existing note is one the worker wrote down, step by step. Before, it also knew by the path that only a daily note could change.
- `guard.mjs keep` and `restore` now cover these notes too: a new text that the download replaces comes back as "(Conflicted copy secondBrain ...)".
- Claude has to read the whole note first, without offset or limit, and a note of more than 64 KB cannot be changed: what it did not see would be lost. A note whose name Obsidian Sync would spell otherwise cannot be changed either, and no folder is made beside one that differs in case only.
- Not possible: a note with HTML, a web image or a code block that runs cannot be written again, because the check of new notes applies to the whole text. Moving, renaming and deleting notes are not built.
- The setting is read when Claude starts and again before each note is written, so a folder that was closed meanwhile is left alone. Undo of a change still works after its folder is closed.

To allow more changes to existing notes later, think again about each row above. When updating Obsidian Headless, compare its source with `gate.mjs` and `guard.mjs` first; a test fails until the version in it is changed.

If it refuses, it says which files. Check the volume first. If the vault itself is damaged, copy unsent notes out of `inbox/`, then run `once` with `SYNC_MODE=mirror-remote`: it makes the server's copy equal to Obsidian Sync, removes everything else and sends nothing.

A changed file in `inbox/` is refused as well. It could be allowed only by giving up the protection against an older copy of the vault, whose old notes in `inbox/` would replace newer ones: the program's list has one hash for each file and cannot tell which side is older. The worker avoids the case by never reusing a name.

Limits: the lock against a second copy of the program is given up after 5 seconds without a sign of life, so only the deployment can guarantee a single one. After a hard kill the container waits for that lock, at most 15 seconds. Obsidian keeps old versions and deleted notes for 1 month on Standard, attachments for 2 weeks (https://obsidian.md/help/sync/version-history).

Kubernetes: one replica, `Recreate`; `/vault` and `/state` on persistent volumes with `ReadWriteOncePod` and `Retain`; worker and sync in the same pod, both as user 10001; no liveness probe; `terminationGracePeriodSeconds: 60`.

## Claude and skills (proposed)

- The worker uses the Claude Agent SDK, not the plain Messages API. Skills on the plain API run in Anthropic's own container, which cannot reach the vault copy. The SDK runs in our container and reads `CLAUDE.md` and skills from disk.
- Working folder: a private copy of the vault for each run, so `templates/` apply and later changes arrive through Sync. The SDK loads no settings from it; the worker passes the text of the root `CLAUDE.md` itself.
- Skills shipped in the image: `obsidian-markdown` (from its public MIT repository), plus a new `voice-to-notes`. Not `obsidian-cli` (needs the desktop app) or `defuddle` (needs the web).
- `CLAUDE.md` has rules that edit existing notes, such as linking a new note from its project. Outside the folders open for changes the app only creates files and adds to daily notes, so it links from the new note and suggests the rest.
- Tools: read and search the vault, create files in existing folders. No Bash and no web. Enforce this in code (a `PreToolUse` hook) and with file permissions, not only in the prompt.
- Limit turns and cost for each run (`maxTurns`, `maxBudgetUsd`). Start with Sonnet 5.6.
- Set the SDK's `skills` option to `obsidian-markdown` and `voice-to-notes`. The SDK still listed its built-in skills at start-up in the trial, so the worker's hook must also refuse any other skill.
- Passwords are removed from notes, but by then Claude has already read the transcript. The review step is the place to remove them.
- First trial on 2026-12-25 with three invented transcripts in a throwaway vault: correct notes, 12 to 16 s and $0.04 to $0.07 each. The user's real transcripts and a larger vault are not measured yet.
- Notes are in the language spoken (user decision, 2026-12-25). Claude chooses an existing folder after the vault's `CLAUDE.md`, and `inbox/` when nothing clearly fits (user decision, 2026-12-26). `templates/` takes no new notes, and `daily-notes/` only those of a day, in the folder of their month. A folder that is gone by the time of writing is replaced by `inbox/`.
- Authentication: `ANTHROPIC_API_KEY`. Docs: https://code.claude.com/docs/en/agent-sdk/skills

## Whisper on CPU

Built in `whisper/`; see `whisper/README.md` for usage and results. There are two models, one in memory at a time, and each request names one. `whisper` is `large-v3-turbo` with int8 quantisation. `parakeet` is Parakeet v3, about six times faster; it writes one language per piece of audio, so recordings are cut at their pauses. In a harder test on 2026-12-26 Whisper left out whole sentences, which is why the other one is offered. It needs about 2.1 GB of memory. Still to do: run the benchmark on an N150 node with the user's own voice. Limit the pod's CPU so it does not starve other workloads. The service follows OpenAI's transcription API, so a hosted provider can replace it.

## Safeguards (proposed)

- The app creates notes and adds text at the end of daily notes. It changes what is in an existing note only in the folders that the owner opened for changes (see "Folders open for changes"), and Undo puts the old text back.
- Blocked folders are a setting for each vault, empty by default (user decision, 2026-12-25). The tools enforce it for both Save and Ask, not only the prompt. Anything the agent reads goes to the AI provider.
- No Git snapshot is needed: the worker only creates files, adds to daily notes and, in the folders open for changes, replaces a note by a new text whose old one MySQL keeps. Undo takes out or puts back only what it finds unchanged.

## Code to reuse (sibling folders in `/home/david/Externo`)

Details, and what to change when copying: `docs/reuse-guide.md`.

- `newspaper`: SvelteKit 3, Svelte 5, Tailwind 4, Google sign-in, Containerfile, CI, and its admin approval system.
- `mentorium-AI/app/src/lib/server/landing/queue.ts`: database-backed job queue with retries.
- `mentorium-AI/app/src/lib/server/ai/anthropic.ts`: Claude API client.
- No audio recording or transcription code was found in the existing repos.

## Vault facts

- Location on the user's computer: `/home/david/Documents/David Notes`. It is not a Git repo.
- Its `CLAUDE.md` defines note conventions, `templates/` holds templates and `.claude/skills/` holds skills.
- The `obsidian-cli` skill controls the desktop app, so it probably will not work in a container.

## Risks and open questions

1. Does Obsidian Headless stay logged in inside a container after restarts? See "Vault sync". Test this early.
2. Is Whisper fast enough on an N150? This matters most for spoken questions, where the user is waiting.
3. Does `large-v3-turbo` do as well with the user's own voice and vocabulary as with the public samples?

Resolved on 2026-12-25: the vault uses the paid Obsidian Sync service; the languages are English and Spanish; no folders are blocked for now.

## Build order

1. Containerised test with `podman compose`: recording -> Whisper -> Claude -> note in a throwaway vault.
2. Obsidian Headless login and sync test, also with a throwaway vault.
3. Ask test: questions in both languages against the throwaway vault, checking the answers and their sources.
4. Web app (PWA): sign-in, admin panel, recording, transcript review, Save and Ask modes, blocked-folders setting.
5. Kubernetes manifests and CI.
6. Linking to and updating existing notes.

## How the work is split between agents

Agreed with the user on 2026-12-25. The main session coordinates: it plans, decides, briefs the agents and checks their work.

| Role | Model |
|---|---|
| Reader: finds and summarises code in sibling repos | Haiku |
| Designer: screens | Opus |
| Builder: writes code from a clear plan | Sonnet |
| Tester: never the agent that wrote the code | Sonnet; Opus for sign-in, admin and vault privacy |

Small tasks stay with the coordinator. Run at most three agents at once, and never two on the same files.

## Metrics

Built on 2026-12-26. With `METRICS_PORT` set, the web app answers `GET /metrics` for Prometheus on that port. It is the only container that does: it reads the numbers of all steps from the database and asks the sync container for its state, so no other network rule had to open and the numbers survive restarts.

- Only counts, times, states and cost. Never a text, title, file name, folder, email or id.
- The port has no sign-in. The public route must only ever go to the app's normal port.
- Sums cover the last 24 hours and are gauges, because rows can be deleted.
- A recording that is transcribed again counts as waiting since its last change, not since its upload.
- How long the transcription took is kept in `recordings.transcribe_ms`. Recordings from before v0.6.0 have none.
- The Grafana dashboard, the scrape and the alert rules are in the Flux repository. No alert is sent to anyone yet: Alertmanager is off there.
- Traces are left for later: little use with one person.
