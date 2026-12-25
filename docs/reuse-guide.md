# Reuse guide: sign-in, admin panel and job queue

From a read of the sibling repos on 2026-12-25. Security-relevant points were checked in the source. "Change" items are Claude's proposals.

## Google sign-in and admin, from `/home/david/Externo/newspaper`

Copy and adapt (under `src/lib/server/` unless noted):

| File | Purpose | Adaptation |
|---|---|---|
| `auth/oidc.ts` | OpenID Connect client: PKCE, code exchange, ID token checks | None |
| `auth/google.ts` | Sign-in flow cookie, identity from claims | None |
| `auth/accounts.ts` | Creates or updates the user row | ADMIN_EMAILS rule, below |
| `auth/session.ts` | Signed session cookie | Drop the local-user session |
| `auth/current.ts` | Who the user is and what they may open | Drop `localAdmin` |
| `auth/user-cache.ts` | 5-second user cache | None |
| `auth/next.ts` | Safe return address after sign-in | None |
| `auth/fake-oidc.ts` | Fake Google for tests | None |
| `admin/users.ts` | Approve, block, unblock, promote, demote, delete | Drop the adult-content actions |
| `db/index.ts`, `db/migrate.ts` | Database pool, migrations at startup | None |
| `src/hooks.server.ts` | Guard on every request | Keep only sign-in, headers and migrations |
| `src/routes/login`, `auth/google`, `logout`, `pendiente`, `bloqueado`, `admin/usuarios` | Pages and endpoints | New design, English text and paths |

Also copy the matching specs: `auth/current.spec.ts`, `auth/google.spec.ts`, `auth/user-cache.spec.ts`, `admin/users.spec.ts`, `db/migrate.spec.ts`, and the relevant parts of `auth/auth.spec.ts`.

Leave behind: reading, magazines, chat, presence, local password login (`auth/users.ts`, `auth/throttle.ts`, `scripts/user.ts`) and the `AUTH_DISABLED` bypass.

### Behaviour to keep

- A new person is `pending`. The admin approves or blocks them.
- Blocking increments `session_version`, so existing sessions stop working on the next request (within 5 seconds on another replica).
- An admin cannot block, demote or delete themselves, or remove the last admin.
- Admin rights are checked on every request under `/admin`, not only on page load, and again inside the action.

### Change

1. **Secure cookies by default.** `newspaper` defaults `COOKIE_SECURE` to false for plain-HTTP LAN use. Here, default to true and allow false only in local development.
2. **Keep SvelteKit's own cross-site check on.** `newspaper` turns it off for its LAN. This app has one HTTPS address, so set `ORIGIN` instead. Also check the Origin header on JSON requests, which that check does not cover.
3. **`ADMIN_EMAILS` applies at every sign-in.** In `newspaper` it only works when the account is first created. With no local login here, a missed setting would lock the owner out.
4. **Add "sign out everywhere".** Signing out only deletes the cookie on that device; a copied cookie would work for up to 7 days. This button increments `session_version`.
5. **Renew sessions while in use,** so a phone used daily is not signed out every 7 days.
6. **Test the wiring.** `newspaper` has no tests for its hook, callback route, admin actions, cookie flags or the full block-then-cut-off path.

### Google setup

- Redirect URIs: `https://secondbrain.martinez-saweczko.es/auth/google/callback`, and `http://localhost:5173/auth/google/callback` for development.
- Scopes: `openid email profile`.
- While the Google app is in "Testing", only listed test users can sign in.
- Settings: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `PUBLIC_ORIGIN`, `ADMIN_EMAILS`, `SESSION_SECRET` (32+ characters), `DATABASE_URL`.

## Job queue, from `/home/david/Externo/mentorium-AI/app`

Source: `src/lib/server/landing/queue.ts`, `landing/jobState.ts` and the `gen_jobs` table in `src/lib/server/db/schema.ts`.

Keep: one `UPDATE` that claims a job with a unique token and a lease, every later write guarded by that token, retries with increasing delays, and closing jobs whose attempts ran out.

Change:

1. **Renew the lease while working.** The original never does, so work longer than its 20-minute lease can run twice, and be paid for twice.
2. **Make note-writing safe to repeat.** The token protects the job row, not the vault. Record which notes a job created before retrying it.
3. **Claim only `uploaded` and `writing` work.** `review` waits for the user and must never be claimed.
4. **Fewer attempts.** The original allows 10 per phase. Use about 3 for calls that cost money.
5. **Store an error code, not the raw message.** The original shows provider error text to the user.

## Project setup, from `newspaper`

Copy the npm scripts, `vite.config.ts` (it holds the SvelteKit config; there is no `svelte.config.js`), ESLint and Prettier config, `drizzle.config.ts`, the two-stage `Containerfile`, and `.github/workflows/` (`pipeline.yml`, `ci.yml`: tests against MySQL, migration check, image pushed to GHCR on version tags). Imports use the `#lib` alias.
