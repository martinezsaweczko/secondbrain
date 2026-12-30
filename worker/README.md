# Worker

Does two things, in two loops that do not wait for each other. It takes approved texts from the queue, has Claude (Agent SDK and the skills in `skills/`) write notes, and puts them in the vault. And it answers questions from the notes in the vault. It is the only part that touches the vault or has the Claude API key.

## How it stays inside its limits

`src/claude.ts` runs Claude for both, so these limits exist once.

1. The transcript or question cannot make Claude Code read a file or run a command by mentioning it (`@file`, `/command`): see `prompt` in `src/claude.ts`. The text arrives letter for letter.
2. Each run gets a private copy of the vault. Hidden folders, blocked folders, links and files that are not Markdown are not in it, so they cannot be read, searched or listed. For a question the whole copy is read-only; for notes, new files can be added, and the notes in the folders that the owner opened for changes (Settings) can be written.
3. `src/gate.ts` decides every tool call: read and search inside the copy, and, for notes only, create new ones in the folders that exist, or text to add to a daily note. In the folders open for changes it also lets through a new text for a note that Claude has read, and a note in a folder that is missing. Anything it does not know is refused.
4. Nothing is loaded from the vault: no settings, hooks, MCP servers or skills. The text of its root `CLAUDE.md` is passed on as conventions.
5. `src/vault.ts` checks the new notes, stores them in MySQL and then publishes them. It never replaces a file, except a daily note by the same note with text added at its end, and a note in a folder open for changes by its new text, if it still is what Claude read. After a crash it continues with the stored notes and does not ask Claude again.

Undo removes a note only if it is still exactly what was created, and text added to a daily note only if it is still there unchanged. A changed note gets its old text back only if it still is what was written. A name, except of a daily note, is never used twice, also after Undo: Obsidian Sync may still know the old note.

All runs of the last 24 hours together may not pass `NOTES_MAX_DAILY_RUNS` (40) or `NOTES_MAX_DAILY_COST_USD` (5). A run is recorded before it starts, and one that was cut off counts as the most it may cost. At the limit, texts wait.

## Questions

`src/questions.ts` looks for a question every half second, `src/ask.ts` has Claude answer it with the skill `answer-from-vault`, and `src/answer.ts` turns what Claude wrote into what the app shows.

- Claude writes the answer as text between two marks and cites notes by path, `[[people/ana.md]]`. So it can be shown while it is written (`questions.answer`, at most twice a second), and code checks each citation. A structured result could not be shown before its end.
- With Sonnet 5.6 (measured 2026-12-26) the API sends the text that follows a thinking block all at once, so an answer mostly appears whole. That is not the worker holding it back.
- Only a note that Claude opened with Read in this run can be a source. Other citations are dropped, and an answer without any source is not shown: it fails, and is tried once more.
- The app gets paragraphs, `- ` and `1. ` lists and `**bold**`, with `[1]`, `[2]` for the sources in the order of first use. Everything else is removed.
- The excerpt of a source is chosen by code from the note itself, without its Markdown.
- A question that is deleted stops Claude within about two seconds.
- Limits of one run and of 24 hours: `ASK_*` in `.env.example`, separate from those of notes.

How a question can fail (`questions.error_code`):

| Code | Meaning | Tried again by itself |
| --- | --- | --- |
| `claude` | the Claude API failed, or the answer had no valid source | once |
| `timeout` | longer than `ASK_MAX_SECONDS` | once |
| `vault` | the vault is missing or empty | once |
| `error` | anything else | once |
| `limit` | `ASK_MAX_TURNS` or `ASK_MAX_COST_USD` reached | no |
| `daily` | the limit of 24 hours is reached | no |
| `setup` | the API key, account or model was refused | no |
| `stopped` | the worker died during every attempt | no |

The folder `.secondbrain/` in the vault holds markers while notes are being published or undone. Obsidian does not sync hidden folders.

## Try it with an invented vault

```sh
cp worker/.env.example worker/.env   # then fill it in; from the project folder
podman compose --profile notes build worker
podman compose --profile notes up -d
```

## Checks

```sh
pnpm install && pnpm check
pnpm test                 # needs MySQL, like the app; uses a stand-in for the Claude API
scripts/smoke-image.sh localhost/secondbrain-worker
```

`skills/obsidian-markdown` comes from [obsidian-skills](https://github.com/kepano/obsidian-skills) (MIT licence, included).

## Claude Code is installed at start

Claude Code and its Agent SDK have no open-source licence, so the public image does not contain them. On first start `src/program.ts` installs the version in `pnpm-lock.yaml` from npm into `/state/program` (about 400 MB) and keeps it. Until then `/readyz` answers 503 and no job is taken. A new locked version replaces the old one. Later starts need no download, but compare every file with the hashes recorded at the installation. That finds damage and later changes, not someone who can also rewrite the record.

`/state` must be a volume of its own: not the vault, and not the `/state` of `sync/`, which holds the Obsidian login. `scripts/check-licences.sh` checks every layer of an image.
