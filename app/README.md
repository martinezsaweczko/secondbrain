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

## Containers

```sh
podman compose -f ../compose.yaml up -d --build app transcriber   # http://localhost:3000
```

The `app` and `transcriber` services use the same database as `pnpm dev` but keep audio in a
volume, not in `app/.recordings`. Run one pair or the other, not both: a transcriber that takes a
recording made by the other side cannot find its file.

## Checks

```sh
pnpm format && pnpm lint && pnpm check
pnpm test          # needs MySQL; see TEST_DATABASE_ADMIN_URL in .env.example
```
