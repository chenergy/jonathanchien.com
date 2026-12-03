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

To update the code later, repeat step 3. To rotate the Instagram token, edit `IG_TOKEN` in step 4.
