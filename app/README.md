# secondBrain

The web app, and its transcriber. Settings are in `.env` (see `.env.example`).

## Develop

Run these from `app/`:

```sh
pnpm install
podman compose -f ../compose.yaml up -d mysql whisper   # database and speech to text
pnpm dev                                                # http://localhost:5173
pnpm transcriber                                        # in a second terminal
```

`pnpm transcriber` takes recordings from the queue and sends them to Whisper. Without it, uploads
wait as "Uploaded, waiting its turn". It reads `app/.env` like `pnpm dev`, and both keep audio in
`app/.recordings` (ignored by Git and by image builds) until you save or discard the transcript.

The first start of Whisper downloads its model, which takes a while.

Set `VAULT_OWNER_EMAIL` in `.env` and that person's approved texts become jobs for the notes worker
(`../worker`). The web app only leaves jobs in MySQL; it never touches the vault.

That person can also ask: `/ask` leaves questions in MySQL for the same worker, and a question's page
reads the answer from there as it grows. Without a worker, questions wait and the page says so.
Everyone else sees that Ask needs a vault. `VAULT_NAME` makes the notes under an answer links into
Obsidian.

Finished questions and recordings are in `/history`, until they are deleted there or grow older than
the person's own limit (Settings; 6 months at first). Texts that never became notes stay until the
person deletes them. The search sends its words in the body of a request, so that no proxy logs
them; only without JavaScript are they in the address.

## Containers

```sh
podman compose -f ../compose.yaml up -d --build app transcriber   # http://localhost:3000
```

The `app` and `transcriber` services use the same database as `pnpm dev` but keep audio in a
volume, not in `app/.recordings`. Run one pair or the other, not both: a transcriber that takes a
recording made by the other side cannot find its file.

## Limits

- A recording may be `MAX_AUDIO_MINUTES` long (60). The app warns and stops by itself; give
  Whisper the same value.
- A person may have 50 recordings that are not text yet. The next stays on their phone.
- The transcriber takes turns between people. Spoken questions go before notes.
- A person may have 10 questions without an answer, of up to 4,000 characters each.
- Audio that no recording points to is moved to `.trash` in the recordings folder after a day,
  and deleted 7 days after the move. If its recording turns up again before that, the file is put
  back. When more of the day-old files are unclaimed than claimed (an empty, restored or wrong
  database), none is moved and the transcriber logs how many. Still, do not point a transcriber
  with another database at the same recordings folder.

## Checks

```sh
pnpm format && pnpm lint && pnpm check
pnpm test          # needs MySQL; see TEST_DATABASE_ADMIN_URL in .env.example
```

The Whisper service has its own tests, which load no model. From the project folder:

```sh
podman run --rm --network none -v ./whisper:/app:ro,z localhost/secondbrain-whisper python -m unittest test_server
```
