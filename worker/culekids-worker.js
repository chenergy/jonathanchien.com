/**
 * The Cule Kids dashboard proxy (Cloudflare Worker).
 *
 * Keeps platform tokens out of the browser and lets the dashboard reach APIs
 * that ad blockers or CORS would otherwise stop. It stores no analytics: every
 * request is passed straight through to the platform. It keeps only sign-in
 * sessions and the TikTok and YouTube logins (in KV), plus uploaded Spotify CSVs.
 *
 * Access: the dashboard signs in with Google. The Worker checks Google's ID
 * token and lets in only the addresses in ALLOWED_EMAILS, then hands out a
 * session token (kept in KV, 7 days). Every API route needs that session.
 *
 * Secrets (Worker → Settings → Variables and secrets, type "Secret"):
 *   IG_TOKEN              Instagram API (Unified login) access token
 *   TIKTOK_CLIENT_SECRET  TikTok app client secret
 *   YT_CLIENT_SECRET      Google OAuth client secret (YouTube uploads)
 *   YT_API_KEY            YouTube Data API key (channel stats for the dashboard)
 * Variables (type "Text"):
 *   ALLOWED_EMAILS        Google accounts allowed in, comma-separated (e.g. theculekids@gmail.com)
 *   TIKTOK_CLIENT_KEY     TikTok app client key
 *   YT_CLIENT_ID          Google OAuth client ID (dashboard sign-in and YouTube uploads)
 * Bindings:
 *   TOKENS                a KV namespace (sessions, TikTok and YouTube logins, uploaded Spotify CSVs)
 *
 * Routes (all need "Authorization: Bearer <session>" except the auth routes and callbacks):
 *   GET  /auth/config                     →  { clientId } for the Google sign-in button
 *   POST /auth/google                     ←  { credential: <Google ID token> } → { session, email, expiresAt }
 *   GET  /auth/me                         →  { email, expiresAt } for the current session
 *   POST /auth/logout                     →  ends the current session
 *   GET /youtube/data/<path>?<params>     →  YouTube Data API v3 (read-only: channels, playlistItems, videos, commentThreads)
 *   GET /instagram/<graph path>?<params>  →  graph.facebook.com/v26.0/<graph path>
 *   POST /tiktok/login                    →  { url }: the TikTok login page to open (one-time setup)
 *   GET /tiktok/callback                  ←  TikTok redirects here after login
 *   GET /tiktok/summary                   →  profile stats + recent videos
 *   POST /tiktok/upload/init              ←  { video_size }: starts a draft upload to the TikTok inbox
 *   PUT  /tiktok/upload/chunk?publish_id=&start=  ←  one chunk of the video (passed through to TikTok)
 *   GET  /tiktok/upload/status?publish_id=        →  TikTok's processing status for that draft
 *   GET    /spotify/files                 →  uploaded Spotify for Creators CSV exports
 *   POST   /spotify/files?name=<file>     ←  upload one (body = CSV text)
 *   DELETE /spotify/files?name=<file>     →  remove one
 *   POST /youtube/login                   →  { url }: the Google login page for YouTube uploads (one-time setup)
 *   GET /youtube/callback                 ←  Google redirects here after login
 *   GET /youtube/token                    →  a short-lived upload-only access token, so the
 *                                            browser can send large video files straight to YouTube
 */

const ALLOWED_ORIGINS = [
  'https://jonathanchien.com',
  'https://www.jonathanchien.com',
  'http://localhost:4000',
];

const GRAPH = 'https://graph.facebook.com/v26.0/';

// Read-only Graph paths the dashboard uses. Anything else is refused.
const INSTAGRAM_PATHS = [
  /^me\/assigned_instagram_accounts$/,
  /^me\/accounts$/,
  /^\d+$/,
  /^\d+\/media$/,
  /^\d+\/insights$/,
];

const TIKTOK_API = 'https://open.tiktokapis.com/v2/';
const TIKTOK_SCOPES = 'user.info.basic,user.info.stats,video.list,video.upload';
// Chunked upload rules from TikTok's media transfer guide: chunks of 5-64 MB
// (the last may be up to 128 MB), files under 5 MB in one piece, sent in order.
const TIKTOK_CHUNK = 10 * 1024 * 1024;
const TIKTOK_VIDEO_TYPES = ['video/mp4', 'video/quicktime', 'video/webm'];
const TIKTOK_KV_KEY = 'tiktok-login';
const SPOTIFY_PREFIX = 'spotify:';
const SPOTIFY_MAX_BYTES = 2 * 1024 * 1024;

// youtube.upload only: it can upload videos and set thumbnails, nothing else.
const YT_SCOPE = 'https://www.googleapis.com/auth/youtube.upload';
const YT_KV_KEY = 'youtube-login';
const YT_DATA = 'https://www.googleapis.com/youtube/v3/';
const YT_DATA_PATHS = ['channels', 'playlistItems', 'videos', 'commentThreads'];

// Dashboard sign-in.
const SESSION_PREFIX = 'session:';
const SESSION_TTL = 7 * 24 * 3600; // seconds
const GOOGLE_ISSUERS = ['accounts.google.com', 'https://accounts.google.com'];
const GOOGLE_CERTS = 'https://www.googleapis.com/oauth2/v3/certs';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin') || '';
    const cors = {
      'Access-Control-Allow-Origin': ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Max-Age': '86400',
      Vary: 'Origin',
    };
    const reply = (status, body) => new Response(JSON.stringify(body), {
      status, headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    const route = request.method + ' ' + url.pathname;
    const isSpotify = url.pathname === '/spotify/files';
    const writes = ['POST /auth/google', 'POST /auth/logout', 'POST /tiktok/login', 'POST /youtube/login',
      'POST /tiktok/upload/init', 'PUT /tiktok/upload/chunk'];
    if (request.method !== 'GET' && !writes.includes(route) && !(isSpotify && ['POST', 'DELETE'].includes(request.method))) {
      return reply(405, { error: { message: 'Method not allowed' } });
    }

    // Provider redirects land here in a browser tab; the one-time state in KV
    // (created by an authorized POST /…/login) is what protects them.
    if (url.pathname === '/tiktok/callback') return tiktokCallback(url, env);
    if (url.pathname === '/youtube/callback') return youtubeCallback(url, env);

    // Sign-in routes (no session yet).
    if (route === 'GET /auth/config') {
      if (!env.YT_CLIENT_ID) return reply(500, { error: { message: 'YT_CLIENT_ID is not set on the Worker' } });
      return reply(200, { clientId: env.YT_CLIENT_ID });
    }
    if (route === 'POST /auth/google') {
      try {
        return reply(200, await googleSignIn(request, env));
      } catch (err) {
        return reply(err.status || 401, { error: { message: err.message, code: err.code } });
      }
    }

    const session = await readSession(request, env);
    if (!session) return reply(401, { error: { message: 'Sign in again', code: 'signed_out' } });

    if (route === 'GET /auth/me') return reply(200, { email: session.email, expiresAt: session.expiresAt });
    if (route === 'POST /auth/logout') {
      await env.TOKENS.delete(SESSION_PREFIX + session.id);
      return reply(200, { ok: true });
    }

    if (url.pathname.startsWith('/youtube/data/')) {
      if (!env.YT_API_KEY) return reply(500, { error: { message: 'YT_API_KEY secret is not set on the Worker' } });
      const path = url.pathname.slice('/youtube/data/'.length);
      if (!YT_DATA_PATHS.includes(path)) return reply(404, { error: { message: 'Unknown YouTube path' } });
      const params = new URLSearchParams(url.search);
      params.set('key', env.YT_API_KEY);
      // Referer lets a key restricted to jonathanchien.com keep working from the Worker.
      const upstream = await fetch(YT_DATA + path + '?' + params.toString(), { headers: { Referer: 'https://jonathanchien.com/' } });
      return new Response(upstream.body, {
        status: upstream.status,
        headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      });
    }

    if (route === 'POST /tiktok/login' || route === 'POST /youtube/login') {
      try {
        return reply(200, { url: await (url.pathname === '/tiktok/login' ? tiktokLogin : youtubeLogin)(url, env) });
      } catch (err) {
        return reply(err.status || 500, { error: { message: err.message } });
      }
    }

    if (url.pathname.startsWith('/instagram/')) {
      if (!env.IG_TOKEN) return reply(500, { error: { message: 'IG_TOKEN secret is not set on the Worker' } });
      const path = url.pathname.slice('/instagram/'.length);
      if (!INSTAGRAM_PATHS.some((re) => re.test(path))) return reply(404, { error: { message: 'Unknown Instagram path' } });

      const params = new URLSearchParams(url.search);
      params.delete('access_token');
      params.set('access_token', env.IG_TOKEN);
      const upstream = await fetch(GRAPH + path + '?' + params.toString());
      return new Response(upstream.body, {
        status: upstream.status,
        headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      });
    }

    if (isSpotify) {
      if (!env.TOKENS) return reply(500, { error: { message: 'The TOKENS KV namespace is not bound to the Worker' } });
      try {
        return reply(200, await spotifyFiles(request, url, env));
      } catch (err) {
        return reply(err.status || 500, { error: { message: err.message } });
      }
    }

    if (url.pathname.startsWith('/tiktok/upload/')) {
      try {
        return reply(200, await tiktokUpload(request, url, env));
      } catch (err) {
        return reply(err.status || 502, { error: { message: err.message, code: err.code } });
      }
    }

    if (url.pathname === '/tiktok/summary') {
      try {
        return reply(200, await tiktokSummary(env));
      } catch (err) {
        return reply(err.status || 502, { error: { message: err.message, code: err.code } });
      }
    }

    if (url.pathname === '/youtube/token') {
      try {
        return reply(200, await youtubeAccessToken(env));
      } catch (err) {
        return reply(err.status || 502, { error: { message: err.message, code: err.code } });
      }
    }

    return reply(404, { error: { message: 'Not found' } });
  },
};

/* --------------------------------------------------------------- Sign-in */

// Checks a Google ID token (from the Sign in with Google button) and, if the
// address is allowed, starts a session. Only a hash of the session token is
// stored, so a KV listing can't be replayed.
async function googleSignIn(request, env) {
  if (!env.TOKENS) throw Object.assign(new Error('The TOKENS KV namespace is not bound to the Worker'), { status: 500 });
  if (!env.YT_CLIENT_ID) throw Object.assign(new Error('YT_CLIENT_ID is not set on the Worker'), { status: 500 });
  const allowed = String(env.ALLOWED_EMAILS || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
  if (!allowed.length) throw Object.assign(new Error('ALLOWED_EMAILS is not set on the Worker'), { status: 500 });

  const body = await request.json().catch(() => ({}));
  const claims = await verifyGoogleIdToken(String(body.credential || ''), env.YT_CLIENT_ID);
  const email = String(claims.email || '').toLowerCase();
  if (!email || claims.email_verified !== true || !allowed.includes(email)) {
    throw Object.assign(new Error((email || 'This account') + ' is not allowed to use this dashboard'), { status: 403, code: 'not_allowed' });
  }

  const token = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const expiresAt = Date.now() + SESSION_TTL * 1000;
  await env.TOKENS.put(SESSION_PREFIX + (await sha256(token)), JSON.stringify({ email, expiresAt }), { expirationTtl: SESSION_TTL });
  return { session: token, email, expiresAt };
}

async function readSession(request, env) {
  const m = /^Bearer (\S+)$/.exec(request.headers.get('Authorization') || '');
  if (!m || !env.TOKENS) return null;
  const id = await sha256(m[1]);
  const data = JSON.parse((await env.TOKENS.get(SESSION_PREFIX + id)) || 'null');
  if (!data || Date.now() >= data.expiresAt) return null;
  // Removing an address from ALLOWED_EMAILS ends its sessions right away.
  const allowed = String(env.ALLOWED_EMAILS || '').split(',').map((e) => e.trim().toLowerCase());
  if (!allowed.includes(data.email)) return null;
  return { id, ...data };
}

// RS256 check against Google's published keys, plus the standard claims.
async function verifyGoogleIdToken(jwt, clientId) {
  const bad = (why) => Object.assign(new Error('Google sign-in could not be verified (' + why + ')'), { status: 401 });
  const parts = jwt.split('.');
  if (parts.length !== 3) throw bad('malformed token');
  let header, claims;
  try {
    header = JSON.parse(new TextDecoder().decode(unbase64url(parts[0])));
    claims = JSON.parse(new TextDecoder().decode(unbase64url(parts[1])));
  } catch (e) { throw bad('malformed token'); }
  if (header.alg !== 'RS256' || !header.kid) throw bad('unexpected algorithm');

  const res = await fetch(GOOGLE_CERTS, { cf: { cacheTtl: 3600, cacheEverything: true } });
  const jwks = await res.json().catch(() => ({}));
  const jwk = (jwks.keys || []).find((k) => k.kid === header.kid);
  if (!jwk) throw bad('unknown signing key');
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, unbase64url(parts[2]),
    new TextEncoder().encode(parts[0] + '.' + parts[1]));
  if (!ok) throw bad('bad signature');

  const now = Date.now() / 1000;
  if (!GOOGLE_ISSUERS.includes(claims.iss)) throw bad('wrong issuer');
  if (claims.aud !== clientId) throw bad('wrong audience');
  if (!(claims.exp > now - 60)) throw bad('expired');
  if (claims.iat && claims.iat > now + 300) throw bad('issued in the future');
  return claims;
}

function base64url(bytes) {
  let bin = '';
  for (const b of new Uint8Array(bytes)) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function unbase64url(s) {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function sha256(text) {
  return base64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}

/* --------------------------------------------------------------- YouTube */

function youtubeSetupError(env) {
  if (!env.TOKENS) return 'The TOKENS KV namespace is not bound to the Worker';
  if (!env.YT_CLIENT_ID) return 'YT_CLIENT_ID is not set on the Worker';
  if (!env.YT_CLIENT_SECRET) return 'YT_CLIENT_SECRET is not set on the Worker';
  return null;
}

// Returns the Google login URL; the dashboard opens it in a new tab.
async function youtubeLogin(url, env) {
  const problem = youtubeSetupError(env);
  if (problem) throw new Error(problem);
  const state = crypto.randomUUID();
  await env.TOKENS.put('youtube-state:' + state, '1', { expirationTtl: 600 });
  const auth = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  auth.search = new URLSearchParams({
    client_id: env.YT_CLIENT_ID,
    redirect_uri: url.origin + '/youtube/callback',
    response_type: 'code',
    scope: YT_SCOPE,
    access_type: 'offline',
    prompt: 'consent', // always return a refresh token
    include_granted_scopes: 'false',
    state,
  }).toString();
  return auth.toString();
}

async function youtubeCallback(url, env) {
  const problem = youtubeSetupError(env);
  if (problem) return page('YouTube is not set up yet', problem, 500);
  if (url.searchParams.get('error')) return page('YouTube login was cancelled', url.searchParams.get('error'), 400);
  const state = url.searchParams.get('state') || '';
  if (!state || !(await env.TOKENS.get('youtube-state:' + state))) {
    return page('Login link expired', 'Start again from the dashboard.', 400);
  }
  await env.TOKENS.delete('youtube-state:' + state);
  try {
    const data = await googleToken(env, {
      grant_type: 'authorization_code',
      code: url.searchParams.get('code') || '',
      redirect_uri: url.origin + '/youtube/callback',
    });
    if (!String(data.scope || '').split(' ').includes(YT_SCOPE)) {
      return page('Upload permission missing', 'Google did not grant upload access. Try again and leave the YouTube box ticked.', 400);
    }
    if (!data.refresh_token) throw new Error('Google did not return a refresh token');
    await env.TOKENS.put(YT_KV_KEY, JSON.stringify({ refresh_token: data.refresh_token }));
    await cacheYoutubeAccess(env, data);
  } catch (err) {
    return page('YouTube login failed', err.message, 502);
  }
  return page('YouTube connected', 'The dashboard can now upload videos to YouTube as private. You can close this tab.');
}

async function googleToken(env, params) {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: env.YT_CLIENT_ID, client_secret: env.YT_CLIENT_SECRET, ...params }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    const err = new Error(data.error_description || data.error || ('Google token request failed (HTTP ' + res.status + ')'));
    if (data.error === 'invalid_grant') Object.assign(err, { status: 409, code: 'not_connected' });
    throw err;
  }
  return data;
}

async function cacheYoutubeAccess(env, data) {
  const access = { access_token: data.access_token, expires_at: Date.now() + (data.expires_in || 3600) * 1000 };
  await env.TOKENS.put(YT_KV_KEY + ':access', JSON.stringify(access), { expirationTtl: Math.max(60, (data.expires_in || 3600) - 300) });
  return access;
}

// Returns { access_token, expires_at } with at least ~5 minutes left.
async function youtubeAccessToken(env) {
  const problem = youtubeSetupError(env);
  if (problem) throw Object.assign(new Error(problem), { status: 500 });
  const login = JSON.parse((await env.TOKENS.get(YT_KV_KEY)) || 'null');
  if (!login) throw Object.assign(new Error('YouTube is not connected yet'), { status: 409, code: 'not_connected' });
  const cached = JSON.parse((await env.TOKENS.get(YT_KV_KEY + ':access')) || 'null');
  if (cached && Date.now() < cached.expires_at - 5 * 60 * 1000) return cached;
  try {
    return await cacheYoutubeAccess(env, await googleToken(env, { grant_type: 'refresh_token', refresh_token: login.refresh_token }));
  } catch (err) {
    if (err.code === 'not_connected') {
      await env.TOKENS.delete(YT_KV_KEY);
      err.message = 'YouTube login expired or was revoked; connect again';
    }
    throw err;
  }
}

/* ---------------------------------------------------------------- TikTok */

function setupError(env) {
  if (!env.TOKENS) return 'The TOKENS KV namespace is not bound to the Worker';
  if (!env.TIKTOK_CLIENT_KEY) return 'TIKTOK_CLIENT_KEY is not set on the Worker';
  if (!env.TIKTOK_CLIENT_SECRET) return 'TIKTOK_CLIENT_SECRET is not set on the Worker';
  return null;
}

function page(title, text, status) {
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  return new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<title>${esc(title)}</title><body style="font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem">` +
    `<h1 style="font-size:1.4rem">${esc(title)}</h1><p>${esc(text)}</p>` +
    `<p><a href="https://jonathanchien.com/theculekids">Back to the dashboard</a></p>`,
    { status: status || 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}

// Returns the TikTok login URL; the dashboard opens it in a new tab.
async function tiktokLogin(url, env) {
  const problem = setupError(env);
  if (problem) throw new Error(problem);
  const state = crypto.randomUUID();
  await env.TOKENS.put('tiktok-state:' + state, '1', { expirationTtl: 600 });
  const auth = new URL('https://www.tiktok.com/v2/auth/authorize/');
  auth.search = new URLSearchParams({
    client_key: env.TIKTOK_CLIENT_KEY,
    scope: TIKTOK_SCOPES,
    response_type: 'code',
    redirect_uri: url.origin + '/tiktok/callback',
    state,
  }).toString();
  return auth.toString();
}

async function tiktokCallback(url, env) {
  const problem = setupError(env);
  if (problem) return page('TikTok is not set up yet', problem, 500);
  if (url.searchParams.get('error')) {
    return page('TikTok login was cancelled', url.searchParams.get('error_description') || url.searchParams.get('error'), 400);
  }
  const state = url.searchParams.get('state') || '';
  if (!state || !(await env.TOKENS.get('tiktok-state:' + state))) {
    return page('Login link expired', 'Start again from the dashboard.', 400);
  }
  await env.TOKENS.delete('tiktok-state:' + state);

  try {
    await tiktokToken(env, {
      grant_type: 'authorization_code',
      code: url.searchParams.get('code') || '',
      redirect_uri: url.origin + '/tiktok/callback',
    });
  } catch (err) {
    return page('TikTok login failed', err.message, 502);
  }
  return page('TikTok connected', 'The dashboard can now show TikTok stats and send drafts to your TikTok inbox. You can close this tab.');
}

// Exchanges a code or refresh token and saves the result to KV.
async function tiktokToken(env, params) {
  const res = await fetch(TIKTOK_API + 'oauth/token/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_key: env.TIKTOK_CLIENT_KEY,
      client_secret: env.TIKTOK_CLIENT_SECRET,
      ...params,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || ('TikTok token request failed (HTTP ' + res.status + ')'));
  }
  const login = {
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_at: Date.now() + (data.expires_in || 86400) * 1000,
    refresh_expires_at: Date.now() + (data.refresh_expires_in || 31536000) * 1000,
    scope: data.scope,
  };
  await env.TOKENS.put(TIKTOK_KV_KEY, JSON.stringify(login));
  return login;
}

async function tiktokAccessToken(env) {
  const problem = setupError(env);
  if (problem) throw Object.assign(new Error(problem), { status: 500 });
  const login = JSON.parse((await env.TOKENS.get(TIKTOK_KV_KEY)) || 'null');
  if (!login) throw Object.assign(new Error('TikTok is not connected yet'), { status: 409, code: 'not_connected' });
  if (Date.now() < login.expires_at - 5 * 60 * 1000) return login.access_token;
  if (Date.now() > login.refresh_expires_at) {
    throw Object.assign(new Error('TikTok login expired; connect again'), { status: 409, code: 'not_connected' });
  }
  const fresh = await tiktokToken(env, { grant_type: 'refresh_token', refresh_token: login.refresh_token });
  return fresh.access_token;
}

async function tiktokSummary(env) {
  const token = await tiktokAccessToken(env);
  const call = async (path, init) => {
    const res = await fetch(TIKTOK_API + path, {
      ...init,
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', ...(init && init.headers) },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || (data.error && data.error.code && data.error.code !== 'ok')) {
      throw Object.assign(new Error((data.error && data.error.message) || ('TikTok API error (HTTP ' + res.status + ')')), { status: 502 });
    }
    return data.data || {};
  };

  const userFields = 'open_id,display_name,avatar_url,follower_count,following_count,likes_count,video_count';
  const user = (await call('user/info/?fields=' + userFields)).user || {};

  const videoFields = 'id,title,video_description,create_time,share_url,duration,view_count,like_count,comment_count,share_count';
  const videos = [];
  let cursor;
  for (let i = 0; i < 3; i++) {
    const page = await call('video/list/?fields=' + videoFields, {
      method: 'POST',
      body: JSON.stringify(cursor ? { max_count: 20, cursor } : { max_count: 20 }),
    });
    videos.push(...(page.videos || []));
    if (!page.has_more) break;
    cursor = page.cursor;
  }
  return { user, videos };
}

/* ----------------------------------------------------- TikTok inbox draft */

// Sends a video to the creator's TikTok inbox as a draft ("Upload" mode); the
// creator finishes and posts it in the TikTok app. The browser sends chunks
// here and the Worker passes each one to TikTok's upload URL, which it keeps in
// KV for the hour TikTok allows.
async function tiktokUpload(request, url, env) {
  const token = await tiktokAccessToken(env);
  const login = JSON.parse((await env.TOKENS.get(TIKTOK_KV_KEY)) || '{}');
  if (!String(login.scope || '').split(',').includes('video.upload')) {
    throw Object.assign(new Error('TikTok needs to be reconnected to allow uploads'), { status: 409, code: 'not_connected' });
  }

  if (url.pathname === '/tiktok/upload/init') {
    const body = await request.json().catch(() => ({}));
    const size = Math.floor(Number(body.video_size));
    if (!(size > 0) || size > 4 * 1024 * 1024 * 1024) throw Object.assign(new Error('Invalid video size'), { status: 400 });
    const chunkSize = size < TIKTOK_CHUNK ? size : TIKTOK_CHUNK;
    const total = Math.max(1, Math.floor(size / chunkSize));
    const data = await tiktokCall(token, 'post/publish/inbox/video/init/', {
      source_info: { source: 'FILE_UPLOAD', video_size: size, chunk_size: chunkSize, total_chunk_count: total },
    });
    await env.TOKENS.put('tiktok-upload:' + data.publish_id, JSON.stringify({ url: data.upload_url, size, chunkSize, total }),
      { expirationTtl: 3600 });
    return { publish_id: data.publish_id, video_size: size, chunk_size: chunkSize, total_chunk_count: total };
  }

  const publishId = url.searchParams.get('publish_id') || '';
  if (!/^[\w.~-]{1,64}$/.test(publishId)) throw Object.assign(new Error('Invalid publish_id'), { status: 400 });

  if (url.pathname === '/tiktok/upload/status') {
    return tiktokCall(token, 'post/publish/status/fetch/', { publish_id: publishId });
  }

  if (url.pathname === '/tiktok/upload/chunk') {
    const job = JSON.parse((await env.TOKENS.get('tiktok-upload:' + publishId)) || 'null');
    if (!job) throw Object.assign(new Error('This upload expired; start it again'), { status: 410 });
    const start = Number(url.searchParams.get('start'));
    const index = start / job.chunkSize;
    const isLast = index === job.total - 1;
    if (!Number.isInteger(index) || index < 0 || index >= job.total) throw Object.assign(new Error('Invalid chunk'), { status: 400 });
    const end = isLast ? job.size - 1 : start + job.chunkSize - 1;
    const type = request.headers.get('Content-Type') || 'video/mp4';
    const bytes = await request.arrayBuffer();
    if (bytes.byteLength !== end - start + 1) throw Object.assign(new Error('Chunk size mismatch'), { status: 400 });
    const res = await fetch(job.url, {
      method: 'PUT',
      headers: {
        'Content-Type': TIKTOK_VIDEO_TYPES.includes(type) ? type : 'video/mp4',
        'Content-Range': 'bytes ' + start + '-' + end + '/' + job.size,
      },
      body: bytes,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw Object.assign(new Error('TikTok refused the chunk (HTTP ' + res.status + ')' + (text ? ': ' + text.slice(0, 200) : '')), { status: 502 });
    }
    return { received: end + 1, done: isLast };
  }

  throw Object.assign(new Error('Not found'), { status: 404 });
}

async function tiktokCall(token, path, payload) {
  const res = await fetch(TIKTOK_API + path, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json; charset=UTF-8' },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  const code = data.error && data.error.code;
  if (!res.ok || (code && code !== 'ok')) {
    const messages = {
      scope_not_authorized: 'TikTok needs to be reconnected to allow uploads',
      spam_risk_too_many_pending_share: 'TikTok allows 5 unposted drafts from apps per day. Post or delete some from your inbox, or try tomorrow.',
      access_token_invalid: 'TikTok login expired; connect again',
    };
    throw Object.assign(new Error(messages[code] || (data.error && data.error.message) || ('TikTok API error (HTTP ' + res.status + ')')), {
      status: code === 'scope_not_authorized' || code === 'access_token_invalid' ? 409 : 502,
      code: code === 'scope_not_authorized' || code === 'access_token_invalid' ? 'not_connected' : code,
    });
  }
  return data.data || {};
}

/* --------------------------------------------------------------- Spotify */

// Spotify for Creators has no API, so the hosts export CSVs and upload them
// from the dashboard. They're kept privately in KV (never in the public repo).
async function spotifyFiles(request, url, env) {
  if (request.method === 'GET') {
    const listed = await env.TOKENS.list({ prefix: SPOTIFY_PREFIX });
    const files = await Promise.all(listed.keys.map(async (k) => {
      const { value, metadata } = await env.TOKENS.getWithMetadata(k.name);
      return { name: k.name.slice(SPOTIFY_PREFIX.length), uploadedAt: metadata && metadata.uploadedAt, csv: value };
    }));
    files.sort((a, b) => String(b.uploadedAt).localeCompare(String(a.uploadedAt)));
    return { files };
  }

  const name = (url.searchParams.get('name') || '').trim();
  if (!/^[\w .()\-]{1,120}$/.test(name)) throw Object.assign(new Error('Invalid file name'), { status: 400 });

  if (request.method === 'DELETE') {
    await env.TOKENS.delete(SPOTIFY_PREFIX + name);
    return { deleted: name };
  }

  const csv = await request.text();
  if (!csv.trim()) throw Object.assign(new Error('The file is empty'), { status: 400 });
  if (csv.length > SPOTIFY_MAX_BYTES) throw Object.assign(new Error('The file is larger than 2 MB'), { status: 413 });
  await env.TOKENS.put(SPOTIFY_PREFIX + name, csv, { metadata: { uploadedAt: new Date().toISOString() } });
  return { saved: name };
}
