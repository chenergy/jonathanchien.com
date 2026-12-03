/**
 * The Cule Kids dashboard proxy (Cloudflare Worker).
 *
 * Keeps platform tokens out of the browser and lets the dashboard reach APIs
 * that ad blockers or CORS would otherwise stop. It stores no analytics: every
 * request is passed straight through to the platform.
 *
 * Secrets (Worker → Settings → Variables and secrets, type "Secret"):
 *   WORKER_TOKEN  shared with the dashboard vault; requests without it are refused
 *   IG_TOKEN      Instagram API (Unified login) access token
 *
 * Routes:
 *   GET /instagram/<graph path>?<params>  →  graph.facebook.com/v26.0/<graph path>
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

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const cors = {
      'Access-Control-Allow-Origin': ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization',
      'Access-Control-Max-Age': '86400',
      Vary: 'Origin',
    };
    const reply = (status, body) => new Response(JSON.stringify(body), {
      status, headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (request.method !== 'GET') return reply(405, { error: { message: 'Method not allowed' } });

    const auth = request.headers.get('Authorization') || '';
    if (!env.WORKER_TOKEN || !safeEqual(auth, 'Bearer ' + env.WORKER_TOKEN)) {
      return reply(401, { error: { message: 'Not authorized' } });
    }

    const url = new URL(request.url);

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

    return reply(404, { error: { message: 'Not found' } });
  },
};

function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
