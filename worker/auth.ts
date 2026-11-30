/**
 * Server side of Google Drive sign-in (OAuth authorization code flow, popup mode).
 *
 * The long-lived refresh token is kept only in an encrypted HttpOnly cookie, so page scripts can't
 * read it and nothing is stored server-side. The browser gets short-lived access tokens and talks
 * to Drive directly; budget data never passes through here.
 *
 * Uses only web-standard APIs: it runs in the Cloudflare Worker and, for `npm run dev`, in Vite.
 */

export interface AuthEnv {
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  /** Random string of at least 32 characters; encrypts the cookie. Changing it signs everyone out. */
  COOKIE_SECRET?: string;
}

type Env = Required<AuthEnv>;

const COOKIE = 'budget_gdrive';
/** The longest lifetime Chrome accepts. Renewed every time the cookie is used. */
const MAX_AGE = 400 * 24 * 60 * 60;
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SCOPE = 'https://www.googleapis.com/auth/drive.appdata';

interface GoogleTokens {
  access_token?: string;
  expires_in?: number;
  refresh_token?: string;
  scope?: string;
  error?: string;
}

const encode = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const decode = (text: string) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

async function cookieKey(secret: string): Promise<CryptoKey> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret));
  return crypto.subtle.importKey('raw', hash, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

async function encrypt(text: string, secret: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await cookieKey(secret), new TextEncoder().encode(text));
  return `${encode(iv)}.${encode(new Uint8Array(data))}`;
}

/** null if the value was tampered with or encrypted with a different secret. */
async function decrypt(value: string, secret: string): Promise<string | null> {
  try {
    const [iv, data] = value.split('.');
    return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: decode(iv) }, await cookieKey(secret), decode(data)));
  } catch {
    return null;
  }
}

function readCookie(request: Request): string | null {
  for (const part of (request.headers.get('Cookie') ?? '').split(';')) {
    const [name, ...value] = part.trim().split('=');
    if (name === COOKIE) return value.join('=') || null;
  }
  return null;
}

function cookie(url: URL, value: string, maxAge: number): string {
  // Not every browser accepts Secure cookies over http, which local development uses.
  const secure = url.hostname === 'localhost' || url.hostname === '127.0.0.1' ? '' : '; Secure';
  return `${COOKIE}=${value}; Path=/api/auth; Max-Age=${maxAge}; HttpOnly; SameSite=Strict${secure}`;
}

function reply(status: number, body: object, setCookie?: string): Response {
  const headers = new Headers({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  if (setCookie) headers.set('Set-Cookie', setCookie);
  return new Response(JSON.stringify(body), { status, headers });
}

async function google(params: Record<string, string>): Promise<{ ok: boolean; tokens: GoogleTokens }> {
  const r = await fetch(TOKEN_URL, { method: 'POST', body: new URLSearchParams(params) });
  const tokens = (await r.json().catch(() => ({}))) as GoogleTokens;
  return { ok: r.ok && !!tokens.access_token, tokens };
}

const access = (t: GoogleTokens) => ({ access_token: t.access_token, expires_in: t.expires_in });

/** Trade the one-time code from Google's popup for tokens, and remember the refresh token. */
async function exchange(request: Request, url: URL, env: Env): Promise<Response> {
  const body = (await request.json().catch(() => null)) as { code?: unknown } | null;
  if (typeof body?.code !== 'string' || !body.code) return reply(400, { error: 'Missing sign-in code.' });

  const { ok, tokens } = await google({
    grant_type: 'authorization_code',
    code: body.code,
    client_id: env.GOOGLE_CLIENT_ID,
    client_secret: env.GOOGLE_CLIENT_SECRET,
    // In popup mode, Google expects the origin of the page that opened the popup.
    redirect_uri: url.origin,
  });
  if (!ok) return reply(502, { error: `Google sign-in failed (${tokens.error ?? 'unknown error'}).` });
  if (!tokens.scope?.split(' ').includes(SCOPE)) return reply(403, { error: "Google Drive access wasn't allowed. Sign in again and allow it." });

  if (tokens.refresh_token) return reply(200, access(tokens), cookie(url, await encrypt(tokens.refresh_token, env.COOKIE_SECRET), MAX_AGE));

  // Google doesn't always send a new refresh token. One we already hold is still good.
  const existing = readCookie(request);
  if (existing && (await decrypt(existing, env.COOKIE_SECRET))) return reply(200, access(tokens));
  return reply(409, {
    error:
      "Google didn't provide a long-lasting sign-in. Remove this app's access at myaccount.google.com/connections, then sign in again. You may need to sign in again on your other devices too.",
  });
}

/** A fresh access token, using the refresh token in the cookie. */
async function token(request: Request, url: URL, env: Env): Promise<Response> {
  const stored = readCookie(request);
  if (!stored) return reply(401, { error: 'Not signed in.' });
  const refreshToken = await decrypt(stored, env.COOKIE_SECRET);
  if (!refreshToken) return reply(401, { error: 'Not signed in.' }, cookie(url, '', 0));

  const { ok, tokens } = await google({
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    client_id: env.GOOGLE_CLIENT_ID,
    client_secret: env.GOOGLE_CLIENT_SECRET,
  });
  // invalid_grant: revoked or expired for good. Anything else may be temporary, so keep the cookie.
  if (tokens.error === 'invalid_grant') return reply(401, { error: 'Google sign-in expired.' }, cookie(url, '', 0));
  if (!ok) return reply(502, { error: `Couldn't renew Google sign-in (${tokens.error ?? 'unknown error'}).` });
  return reply(200, access(tokens), cookie(url, stored, MAX_AGE));
}

export async function handleAuth(request: Request, env: AuthEnv): Promise<Response> {
  const url = new URL(request.url);
  const route = url.pathname;
  if (route !== '/api/auth/exchange' && route !== '/api/auth/token' && route !== '/api/auth/signout') return reply(404, { error: 'Not found.' });
  if (request.method !== 'POST') return reply(405, { error: 'Method not allowed.' });
  // Blocks forged requests: other sites can't send this header without CORS permission, which we never give.
  if (request.headers.get('Origin') !== url.origin || request.headers.get('X-Requested-With') !== 'XmlHttpRequest') {
    return reply(403, { error: 'Forbidden.' });
  }

  // Signs out this browser only. Revoking at Google could sign out the user's other devices too.
  if (route === '/api/auth/signout') return reply(200, {}, cookie(url, '', 0));

  const { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, COOKIE_SECRET } = env;
  if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET || !COOKIE_SECRET || COOKIE_SECRET.length < 32) {
    // Names only, never values, so a misconfigured deployment can be fixed without guessing.
    const problems = Object.entries({ GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, COOKIE_SECRET }).flatMap(([name, value]) =>
      !value ? [`${name} is missing`] : name === 'COOKIE_SECRET' && value.length < 32 ? [`${name} is shorter than 32 characters`] : [],
    );
    return reply(500, { error: `Google sign-in isn't set up on the server: ${problems.join(', ')}. See the README.` });
  }
  const full: Env = { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, COOKIE_SECRET };
  try {
    return await (route === '/api/auth/exchange' ? exchange(request, url, full) : token(request, url, full));
  } catch {
    return reply(502, { error: "Couldn't reach Google. Try again shortly." });
  }
}
