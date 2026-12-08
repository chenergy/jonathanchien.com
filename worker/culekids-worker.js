/**
 * The Cule Kids dashboard proxy (Cloudflare Worker).
 *
 * Keeps platform tokens out of the browser and lets the dashboard reach APIs
 * that ad blockers or CORS would otherwise stop. It stores no analytics: every
 * request is passed straight through to the platform. The only thing it keeps
 * are the TikTok and YouTube logins (in KV), because their tokens expire.
 *
 * Secrets (Worker → Settings → Variables and secrets, type "Secret"):
 *   WORKER_TOKEN          shared with the dashboard vault; requests without it are refused
 *   IG_TOKEN              Instagram API (Unified login) access token
 *   TIKTOK_CLIENT_SECRET  TikTok app client secret
 *   YT_CLIENT_SECRET      Google OAuth client secret (YouTube uploads)
 * Variables (type "Text"):
 *   TIKTOK_CLIENT_KEY     TikTok app client key
 *   YT_CLIENT_ID          Google OAuth client ID (YouTube uploads)
 * Bindings:
 *   TOKENS                a KV namespace (stores the TikTok and YouTube logins and uploaded Spotify CSVs)
 *
 * Routes:
 *   GET /instagram/<graph path>?<params>  →  graph.facebook.com/v26.0/<graph path>
 *   GET /tiktok/login?key=<WORKER_TOKEN>  →  starts the one-time TikTok login
 *   GET /tiktok/callback                  ←  TikTok redirects here after login
 *   GET /tiktok/summary                   →  profile stats + recent videos
 *   POST /tiktok/upload/init              ←  { video_size }: starts a draft upload to the TikTok inbox
 *   PUT  /tiktok/upload/chunk?publish_id=&start=  ←  one chunk of the video (passed through to TikTok)
 *   GET  /tiktok/upload/status?publish_id=        →  TikTok's processing status for that draft
 *   GET    /spotify/files                 →  uploaded Spotify for Creators CSV exports
 *   POST   /spotify/files?name=<file>     ←  upload one (body = CSV text)
 *   DELETE /spotify/files?name=<file>     →  remove one
 *   GET /youtube/login?key=<WORKER_TOKEN> →  starts the one-time YouTube (Google) login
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
    const isSpotify = url.pathname === '/spotify/files';
    const isTiktokUpload = (url.pathname === '/tiktok/upload/init' && request.method === 'POST') ||
      (url.pathname === '/tiktok/upload/chunk' && request.method === 'PUT');
    if (request.method !== 'GET' && !isTiktokUpload && !(isSpotify && ['POST', 'DELETE'].includes(request.method))) {
      return reply(405, { error: { message: 'Method not allowed' } });
    }

    // Browser-navigation routes for the one-time TikTok login (no Authorization header possible).
    if (url.pathname === '/tiktok/login') return tiktokLogin(url, env);
    if (url.pathname === '/tiktok/callback') return tiktokCallback(url, env);
    if (url.pathname === '/youtube/login') return youtubeLogin(url, env);
    if (url.pathname === '/youtube/callback') return youtubeCallback(url, env);

    const auth = request.headers.get('Authorization') || '';
    if (!env.WORKER_TOKEN || !safeEqual(auth, 'Bearer ' + env.WORKER_TOKEN)) {
      return reply(401, { error: { message: 'Not authorized' } });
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

/* --------------------------------------------------------------- YouTube */

function youtubeSetupError(env) {
  if (!env.TOKENS) return 'The TOKENS KV namespace is not bound to the Worker';
  if (!env.YT_CLIENT_ID) return 'YT_CLIENT_ID is not set on the Worker';
  if (!env.YT_CLIENT_SECRET) return 'YT_CLIENT_SECRET is not set on the Worker';
  return null;
}

async function youtubeLogin(url, env) {
  const problem = youtubeSetupError(env);
  if (problem) return page('YouTube is not set up yet', problem, 500);
  if (!env.WORKER_TOKEN || !safeEqual(url.searchParams.get('key') || '', env.WORKER_TOKEN)) {
    return page('Not authorized', 'Open this link from the unlocked dashboard.', 401);
  }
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
  return Response.redirect(auth.toString(), 302);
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

async function tiktokLogin(url, env) {
  const problem = setupError(env);
  if (problem) return page('TikTok is not set up yet', problem, 500);
  if (!env.WORKER_TOKEN || !safeEqual(url.searchParams.get('key') || '', env.WORKER_TOKEN)) {
    return page('Not authorized', 'Open this link from the unlocked dashboard.', 401);
  }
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
  return Response.redirect(auth.toString(), 302);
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

function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
