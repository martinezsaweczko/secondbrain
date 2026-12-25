# Notes worker

Takes approved texts from the queue, has Claude (Agent SDK and the skills in `skills/`) write notes, and puts them in the `inbox/` folder of the vault. It is the only part that touches the vault or has the Claude API key.

## How it stays inside its limits

1. The transcript cannot make Claude Code read a file or run a command by mentioning it (`@file`, `/command`): see `prompt` in `src/claude.ts`. The text arrives letter for letter.
1. Each run gets a private copy of the vault. Hidden folders, blocked folders, links and files that are not Markdown are not in it, so they cannot be read, searched or listed. The copy is read-only except for new files in `inbox/`.
2. `src/gate.ts` decides every tool call: read and search inside the copy, and create new notes directly in its `inbox/`. Anything it does not know is refused.
3. Nothing is loaded from the vault: no settings, hooks, MCP servers or skills. The text of its root `CLAUDE.md` is passed on as conventions.
4. `src/vault.ts` checks the new notes, stores them in MySQL and then publishes them. It never replaces a file. After a crash it continues with the stored notes and does not ask Claude again.

Undo removes a note only if it is still exactly what was created. A name is never used twice, also after Undo: Obsidian Sync may still know the old note.

All runs of the last 24 hours together may not pass `NOTES_MAX_DAILY_RUNS` (40) or `NOTES_MAX_DAILY_COST_USD` (5). A run is recorded before it starts, and one that was cut off counts as the most it may cost. At the limit, texts wait.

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
