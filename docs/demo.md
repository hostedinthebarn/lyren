# A public demo instance

A demo instance is an ordinary Lyren Plan Worker with `DEMO_MODE` on. It shows the app to anybody, with fictional data, and puts itself back every hour. Everything about it is a setting of the instance configuration ([docs/cloudflare.md](cloudflare.md#your-instance-configuration)); nothing is in the code.

## What visitors get

- A sign-in page that prints the shared email and password, and a "Connect an AI assistant" section with the MCP address and the bearer token.
- One shared `member` account. It can read and change tasks in the demo space. It cannot change the account, the members, the space or the instance: every other write to the directory is refused with 403 (signing out and display preferences still work).
- Three fictional projects (an online store launch, a spring campaign, a warehouse move) with milestones, epics, tasks that wait on each other, comments and worklogs.
- The MCP tool `delete_task` is hidden.
- Every signed-in page carries a banner: "Demo data, resets every hour; don't enter personal information." It shows only while `DEMO_MODE` is on.

An owner account (instance administrator) owns the space. Its password is random and unknown, and its sessions are deleted, so nobody signs in as it.

## Settings

All of them go in `vars` of the instance configuration. They are published to every visitor, so they are not secrets, and the file is git-ignored.

- `DEMO_MODE`: `true` turns the demo on. It also needs `PUBLIC_URL`.
- `DEMO_PASSWORD`: the shared password, at least 8 characters.
- `DEMO_TOKEN`: the published personal access token: `lyr_pat_` and 43 base64url characters. Make one with `echo "lyr_pat_$(openssl rand -base64 33 | tr '+/' '-_' | cut -c1-43)"`. Use one made for the demo only.
- `DEMO_EMAIL`, `DEMO_OWNER_EMAIL`: default to `demo@` and `owner@` plus the host of `PUBLIC_URL`. They must differ.
- `DEMO_SPACE_NAME`: default `Demo`.
- `DEMO_RESET_MINUTES`: default 60, from 5 to 1440.

Any other spelling of `DEMO_MODE` than true or false is refused at the start, and so is `DEMO_MODE` on Node: the set-up and the reset run on Cloudflare only. Keep mail on `log`. `DEMO_MODE` turns passkeys off, so leave `WEBAUTHN_RP_ID` out (setting it is an error).

The demo changes and resets only the two accounts and the space it made itself. If `DEMO_EMAIL` or `DEMO_OWNER_EMAIL` already belongs to another account, the directory answers 503 and the log names the variable: choose another address.

## The reset

The directory object keeps one alarm, aligned to the clock (every `DEMO_RESET_MINUTES` since midnight UTC). Each time it fires, the space's database is emptied and built again from the seed, and the shared account and token are put back as configured (a changed password, extra tokens and a revoked token are repaired too). The same repair runs when the Worker starts. A failed reset is logged and tried again at the next alarm (until then the space answers 503 if its data is already gone); the usual maintenance runs after it either way. The shared account's sessions are ended by a reset too, so a visitor signs in again on the new data.

## Connecting claude.ai

This needs the request headers field, which Claude shows only to accounts that have that feature; without it, use Claude Code (`claude mcp add --transport http`, with `--header`). Settings, Connectors, Add custom connector. Choose no sign-in: the header is the only credential. URL: `https://<host>/api/mcp`. Open the advanced or request headers field and add the header `Authorization`, with the word `Bearer`, a space and the value of `DEMO_TOKEN` as its value. The sign-in page shows both.

## Limits on the Free plan

The Free plan allows 100,000 Durable Object requests, 100,000 rows written and 5 million rows read a day. Each hourly reset writes a few hundred rows, so it is small beside what visitors do. A rate-limiting rule stops floods but needs the host to be in a zone of the account ([step 9](cloudflare.md#9-the-rate-limiting-rule)); it matches on path only.

## Deploying

The host must be a custom domain on a zone in the Cloudflare account. Follow [Deploying, step by step](cloudflare.md#deploying-step-by-step) with the demo settings above. After the first deploy, check from outside: the sign-in page shows the hint, `GET /api/auth/...` instance info carries `demo`, signing in with the shared login works, and a `POST` to the directory (for example changing the password) answers 403.
