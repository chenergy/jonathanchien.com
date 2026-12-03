# Cule Kids dashboard Worker

A small Cloudflare Worker that the `/theculekids` dashboard calls for platforms
that need secret tokens (Instagram now, TikTok next). It holds the tokens as
Worker secrets, passes each request straight through to the platform, and
stores nothing else. It also keeps ad blockers from breaking the dashboard,
since requests go to `workers.dev` instead of `facebook.com`.

## Deploy (Cloudflare dashboard, no CLI)

1. Sign up at dash.cloudflare.com (free plan).
2. **Workers & Pages → Create → Create Worker** (start from "Hello World").
   Name it `culekids-api` and click **Deploy**.
3. Click **Edit code**, replace everything with `culekids-worker.js`, and **Deploy**.
4. **Settings → Variables and secrets → Add**, type **Secret**:
   - `WORKER_TOKEN`: the shared token (also stored in the dashboard vault)
   - `IG_TOKEN`: the Instagram access token
5. Copy the Worker URL, e.g. `https://culekids-api.<subdomain>.workers.dev`.

Then lock the URL and token into the dashboard vault:

```bash
OLD_PASSWORD="<password>" node tools/theculekids-lock.js "<password>" \
  workerUrl=https://culekids-api.<subdomain>.workers.dev workerToken=<WORKER_TOKEN> instagramToken=
```

## TikTok

1. **Storage → KV → Create** a namespace called `culekids-tokens`.
2. In the Worker: **Settings → Bindings → Add → KV namespace**, variable name `TOKENS`, pick `culekids-tokens`.
3. **Settings → Variables and secrets**: add `TIKTOK_CLIENT_KEY` (type Text) and `TIKTOK_CLIENT_SECRET` (type Secret).
4. In the TikTok developer app, set the Login Kit redirect URI to `https://<worker url>/tiktok/callback`.
5. Unlock the dashboard and click **Connect TikTok** on the TikTok card. Log in as the show's account once;
   the Worker keeps the login in KV and refreshes it daily (the refresh token lasts about a year).

To update the code later, repeat step 3. To rotate the Instagram token, edit `IG_TOKEN` in step 4.
