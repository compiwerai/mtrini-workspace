# Mtrini free-model relay

A small Cloudflare Worker that gives Mtrini Workspace users a free model with no key:
Qwen3.8 27B on [Heabsy](https://heabsy.com), sponsored by Heabsy.

```
Mtrini Workspace  →  this relay (holds the sponsored key, counts spend)  →  Heabsy API
```

The key never ships inside the app. The relay forwards chat requests, forces the model to
`qwen38`, caps answer length, and keeps spending inside the sponsorship with daily limits:

| Limit | Default | Setting |
|---|---|---|
| Per install, per day | $0.10 | `USER_DAILY_USD` |
| Per IP address, per day | $0.30 | `IP_DAILY_USD` |
| Everyone together, per day | $1.60 (under $50 a month) | `GLOBAL_DAILY_USD` |
| Requests per minute, per install / overall | 10 / 50 (the key allows 60) | `USER_RPM` / `GLOBAL_RPM` |
| Requests running at once, per install / overall | 2 / 8 (the key allows 8) | `USER_CONCURRENCY` / `GLOBAL_CONCURRENCY` |

Days are UTC. Counters (spend per anonymous install id, per hashed IP, and in total) are
deleted when the day changes. Prompts and answers are never stored.

Cost is computed from each response's token usage at Heabsy's list prices
(`PRICE_*_PER_M`). One request can run past a limit before the next one is refused, so
real spend can exceed a limit by about one request.

## Deploy (about 10 minutes)

You need Node.js (already installed) and a free Cloudflare account.

1. **Create the account.** Sign up at https://dash.cloudflare.com/sign-up and confirm your
   email. The free Workers plan is enough. No card is needed.
2. **Open a terminal in this folder:**
   ```
   cd C:\Users\NB\Desktop\Ayham\MTRINI-WORKSPACE\relay
   ```
3. **Log in.** This opens your browser; click **Allow**:
   ```
   npx wrangler login
   ```
4. **Add the Heabsy key as a secret.** Wrangler asks for the value: paste the key and press
   Enter. It's stored encrypted in Cloudflare and never appears in this folder or in Git.
   ```
   npx wrangler secret put HEABSY_KEY
   ```
   Until Konstantin sends the sponsored key, you can use your own trial key (the $20
   credit) to test. Run the same command again with the sponsored key before launch.
5. **Deploy:**
   ```
   npx wrangler deploy
   ```
   The first time, it asks you to choose a `workers.dev` subdomain (for example
   `compiwerai`). At the end it prints the relay's address, like
   `https://mtrini-free.compiwerai.workers.dev`.
6. **Check it:** open `https://mtrini-free.<your-subdomain>.workers.dev/health` in a browser.
   It should show `"configured": true`.
7. **Put the address in the app:** set `FREE_RELAY_URL` in
   `backend/mtrini/providers/free.py` to that address (it's not secret), then build and
   release. Until then the free model stays hidden in the app.

## Compiwer Free (a second relay, same code)

`wrangler.compiwer.toml` runs this code again as `compiwer-free`: Grok 4.7 (`grok-4.7`)
from [100miliongrok](https://100miliongrok.top), a free OpenAI-compatible service that gives
signed-up accounts free tokens a day. Its prices are all 1.00, so its `*_USD` limits read as
millions of tokens: 10M per install, 25M per IP, 500M for everyone a day (about 3.5B a week,
well under the key's 20B weekly allowance).

The key goes in the secret `UPSTREAM_KEYS`. With more than one key (commas or new lines between
them), each request starts on the next key, and a key that is refused moves the request to the next.
Only add keys from people who agreed to share them.

In PowerShell, in this folder:

```
npx wrangler deploy -c wrangler.compiwer.toml
```

```
Get-Content $env:USERPROFILE\Documents\apikeys\apikey1.txt | npx wrangler secret put UPSTREAM_KEYS -c wrangler.compiwer.toml
```

Check `https://compiwer-free.<your-subdomain>.workers.dev/health` shows `"configured": true`.
The app looks for it at `COMPIWER_RELAY_URL` in `backend/mtrini/providers/free.py`.

## Compiwer Free · DeepSeek (a third relay, same code)

`wrangler.compiwer-deepseek.toml` runs the code again as `compiwer-deepseek`: DeepSeek V4.1 Flash
(`deepseek-v4.1-flash`). Powered by [100miliongrok](https://100miliongrok.top). The key gets 100M
tokens a day, so with all prices at 1.00 the limits read as millions of tokens: 2M per install,
5M per IP and 90M for everyone per day. This is Compiwer Free's second model; Grok 4.7 stays
available through the relay above.

Deploy and set its key (paste the key when prompted — don't put it in the repo):

```
npx wrangler deploy -c wrangler.compiwer-deepseek.toml
npx wrangler secret put UPSTREAM_KEYS -c wrangler.compiwer-deepseek.toml
```

As with the Grok relay, `UPSTREAM_KEYS` may hold several keys (commas or new lines between them):
requests rotate through them and a refused key is retried on the next one. Only add keys from
people who agreed to share them. `/health` reports how many keys are configured and, with
`?install=<install-id>`, today's usage for that install.

Check `https://compiwer-deepseek.<your-subdomain>.workers.dev/health` shows `"configured": true`.
Set that address as `COMPIWER_DEEPSEEK_RELAY_URL` in `backend/mtrini/providers/free.py` before
building the app (or override it locally with `MTRINI_COMPIWER_DEEPSEEK_URL`).

## Compiwer Free · GLM 5.3 Flash

`wrangler.compiwer-glm.toml` runs the same code as `compiwer-glm`: GLM 5.3 Flash
(`glm-5.3-flash`) from [100miliongrok](https://100miliongrok.top). Deploy it and set its
`UPSTREAM_KEYS` secret the same way as the other relays.

## Change limits or prices

Edit `[vars]` in `wrangler.toml` (or `wrangler.compiwer.toml`, `wrangler.compiwer-deepseek.toml`),
then run `npx wrangler deploy` with the matching `-c` flag again.
To see live logs: `npx wrangler tail`.

## Test

```
npm test
```
