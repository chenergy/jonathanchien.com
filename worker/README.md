# Cule Kids dashboard Worker

A small Cloudflare Worker that the `/theculekids` dashboard calls for platforms
that need secret tokens (Instagram, TikTok, and YouTube uploads). It holds the tokens as
Worker secrets, passes each request straight through to the platform, and
stores nothing else. It also keeps ad blockers from breaking the dashboard,
since requests go to `workers.dev` instead of `facebook.com`.

## Deploy (Cloudflare dashboard, no CLI)

1. Sign up at dash.cloudflare.com (free plan).
2. **Workers & Pages → Create → Create Worker** (start from "Hello World").
   Name it `culekids-api` and click **Deploy**.
3. Click **Edit code**, replace everything with `culekids-worker.js`, and **Deploy**.
4. **Settings → Variables and secrets → Add**, type **Secret**:
   - `IG_TOKEN`: the Instagram access token
   - `YT_API_KEY`: the YouTube Data API key (for the YouTube stats card)
5. Set up **Dashboard sign-in** below; the dashboard needs it for everything.

The dashboard's code has the Worker URL built in (`WORKER_URL` at the top of
`assets/js/theculekids.js`); change it there if the Worker moves.

## Dashboard sign-in

The dashboard uses Sign in with Google. Google gives the page a signed ID token,
the Worker checks it (signature, audience, expiry, verified email) and lets in
only the addresses in `ALLOWED_EMAILS`. It then gives the browser a session
token that lasts 7 days; **Sign out** ends it. Only a hash of each session is kept
in KV. Removing an address from `ALLOWED_EMAILS` ends its sessions at once.

It reuses the Google OAuth client from *YouTube uploads* below (set that up first,
at least steps 1 to 6).

1. In Google Cloud, **Google Auth Platform → Clients**, open that Web client and
   under **Authorized JavaScript origins** add `https://jonathanchien.com`
   (and `https://www.jonathanchien.com`; add `http://localhost:4000` for local testing). Save.
   Sign-in only asks for the email address, so no extra scopes or verification are needed.
2. In the Worker, **Settings → Variables and secrets**: add `ALLOWED_EMAILS`
   (Text), e.g. `theculekids@gmail.com`. Separate several with commas.
3. Paste the latest `culekids-worker.js` and deploy.

The YouTube key now stays on the Worker, which sends it with a
`Referer: https://jonathanchien.com/` header, so a key restricted to
`jonathanchien.com/*` still works. Restrict it to the YouTube Data API v3 too.

## TikTok

1. **Storage → KV → Create** a namespace called `culekids-tokens`.
2. In the Worker: **Settings → Bindings → Add → KV namespace**, variable name `TOKENS`, pick `culekids-tokens`.
3. **Settings → Variables and secrets**: add `TIKTOK_CLIENT_KEY` (type Text) and `TIKTOK_CLIENT_SECRET` (type Secret).
4. In the TikTok developer app, set the Login Kit redirect URI to `https://<worker url>/tiktok/callback`.
5. Sign in to the dashboard and click **Connect TikTok** on the TikTok card. Log in as the show's account once;
   the Worker keeps the login in KV and refreshes it daily (the refresh token lasts about a year).

### TikTok drafts

The New post form can send short videos to the TikTok inbox as drafts. This needs
the **Content Posting API** product on the TikTok app with the `video.upload`
scope. After deploying the latest Worker code, press **Reconnect TikTok** (shown
on the form's TikTok card) once to approve the new permission. The video passes
through the Worker in 10 MB chunks and isn't stored. TikTok allows 5 unposted
app drafts per 24 hours, and videos up to 10 minutes.

## YouTube uploads

The New post form uploads to YouTube as **private** videos. The Worker keeps the
Google login (in the same `TOKENS` KV namespace) and gives the dashboard
short-lived, upload-only access tokens, so the video goes straight from the
browser to YouTube.

1. In [Google Cloud Console](https://console.cloud.google.com/), open the project
   that has the YouTube Data API v3 enabled (the dashboard's API key project works).
2. **Google Auth Platform → Branding**: app name, support email, and
   - home page `https://jonathanchien.com/theculekids.html`
   - privacy policy `https://jonathanchien.com/theculekids-privacy.html`
   - terms `https://jonathanchien.com/theculekids-terms.html`
3. **Audience**: External, then **Publish app** so it is *In production*. (In
   Testing, Google expires the login every 7 days.) Skip Google's verification;
   at sign-in you'll click **Advanced → Go to … (unsafe)** once.
4. **Data access → Add or remove scopes**: add `.../auth/youtube.upload`.
5. **Clients → Create client → Web application**, with authorized redirect URI
   `https://<worker url>/youtube/callback`. Copy the client ID and secret.
6. In the Worker: **Settings → Variables and secrets**: add `YT_CLIENT_ID` (Text)
   and `YT_CLIENT_SECRET` (Secret). Paste the latest `culekids-worker.js` and deploy.
7. On the dashboard, open **New post**, fill in a video, and press **Upload to
   YouTube as private**. The first time, it shows **Connect YouTube**: sign in
   with the account that owns The Cule Kids channel and pick that channel.

**Before relying on it:** YouTube locks every video uploaded by an unaudited API
project as private for good; it can't be made public later. Submit the
[YouTube API audit form](https://support.google.com/youtube/contact/yt_api_form)
and wait for approval before uploading real episodes. Custom thumbnails also need
a [verified channel](https://www.youtube.com/verify).

To update the code later, repeat step 3. To rotate the Instagram token, edit `IG_TOKEN` in step 4.
