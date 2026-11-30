import { afterEach, describe, expect, it, vi } from 'vitest';
import { handleAuth } from './auth';

const ENV = { GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret', COOKIE_SECRET: 'x'.repeat(32) };
const ORIGIN = 'https://app.example';
const SCOPE = 'https://www.googleapis.com/auth/drive.appdata';

function post(path: string, { body, cookie, headers }: { body?: object; cookie?: string; headers?: Record<string, string> } = {}) {
  return new Request(`${ORIGIN}/api/auth/${path}`, {
    method: 'POST',
    headers: { Origin: ORIGIN, 'X-Requested-With': 'XmlHttpRequest', ...(cookie ? { Cookie: cookie } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
}

/** Stand in for Google's token endpoint; returns the form fields of each call. */
function fakeGoogle(reply: object, status = 200) {
  const calls: Record<string, string>[] = [];
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    calls.push(Object.fromEntries(init.body as URLSearchParams));
    return new Response(JSON.stringify(reply), { status });
  });
  return calls;
}

async function signInCookie(): Promise<string> {
  fakeGoogle({ access_token: 'a1', expires_in: 3600, refresh_token: 'refresh-1', scope: SCOPE });
  const r = await handleAuth(post('exchange', { body: { code: 'c' } }), ENV);
  return r.headers.get('Set-Cookie')!.split(';')[0];
}

describe('sign-in endpoints', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('exchanges a code and keeps the refresh token only in an encrypted HttpOnly cookie', async () => {
    const calls = fakeGoogle({ access_token: 'a1', expires_in: 3600, refresh_token: 'refresh-1', scope: SCOPE });
    const r = await handleAuth(post('exchange', { body: { code: 'c' } }), ENV);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ access_token: 'a1', expires_in: 3600 });
    expect(calls[0]).toMatchObject({ grant_type: 'authorization_code', code: 'c', redirect_uri: ORIGIN });
    const set = r.headers.get('Set-Cookie')!;
    expect(set).not.toContain('refresh-1');
    for (const flag of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/api/auth']) expect(set).toContain(flag);
  });

  it('renews an access token from the cookie', async () => {
    const cookie = await signInCookie();
    const calls = fakeGoogle({ access_token: 'a2', expires_in: 3600 });
    const r = await handleAuth(post('token', { cookie }), ENV);
    expect(await r.json()).toEqual({ access_token: 'a2', expires_in: 3600 });
    expect(calls[0]).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'refresh-1' });
    expect(r.headers.get('Set-Cookie')).toContain(cookie);
  });

  it('clears the cookie when Google rejects the refresh token, but not on temporary errors', async () => {
    const cookie = await signInCookie();
    fakeGoogle({ error: 'temporarily_unavailable' }, 503);
    const temporary = await handleAuth(post('token', { cookie }), ENV);
    expect(temporary.status).toBe(502);
    expect(temporary.headers.get('Set-Cookie')).toBeNull();

    fakeGoogle({ error: 'invalid_grant' }, 400);
    const revoked = await handleAuth(post('token', { cookie }), ENV);
    expect(revoked.status).toBe(401);
    expect(revoked.headers.get('Set-Cookie')).toContain('Max-Age=0');
  });

  it('rejects a missing, tampered or differently encrypted cookie without calling Google', async () => {
    const cookie = await signInCookie();
    const calls = fakeGoogle({ access_token: 'no' });
    expect((await handleAuth(post('token'), ENV)).status).toBe(401);
    expect((await handleAuth(post('token', { cookie: `${cookie}AAAA` }), ENV)).status).toBe(401);
    expect((await handleAuth(post('token', { cookie }), { ...ENV, COOKIE_SECRET: 'y'.repeat(32) })).status).toBe(401);
    expect(calls).toHaveLength(0);
  });

  it('keeps an existing sign-in when Google sends no new refresh token, and explains when there is none', async () => {
    const cookie = await signInCookie();
    fakeGoogle({ access_token: 'a3', expires_in: 3600, scope: SCOPE });
    expect((await handleAuth(post('exchange', { body: { code: 'c' }, cookie }), ENV)).status).toBe(200);
    expect((await handleAuth(post('exchange', { body: { code: 'c' } }), ENV)).status).toBe(409);
  });

  it('requires Drive access to have been granted', async () => {
    fakeGoogle({ access_token: 'a1', expires_in: 3600, refresh_token: 'r', scope: 'openid' });
    const r = await handleAuth(post('exchange', { body: { code: 'c' } }), ENV);
    expect(r.status).toBe(403);
    expect(r.headers.get('Set-Cookie')).toBeNull();
  });

  it('blocks requests from other sites and non-POST requests', async () => {
    for (const headers of [{ Origin: 'https://evil.example' }, { 'X-Requested-With': '' }] as Record<string, string>[]) {
      for (const path of ['exchange', 'token', 'signout']) expect((await handleAuth(post(path, { headers }), ENV)).status).toBe(403);
    }
    expect((await handleAuth(new Request(`${ORIGIN}/api/auth/token`), ENV)).status).toBe(405);
  });

  it('signs out by clearing the cookie, and reports missing server setup', async () => {
    expect((await handleAuth(post('signout'), ENV)).headers.get('Set-Cookie')).toContain('Max-Age=0');
    const unset = await handleAuth(post('token'), { GOOGLE_CLIENT_ID: 'id', COOKIE_SECRET: 'too-short' });
    expect(unset.status).toBe(500);
    expect(await unset.json()).toEqual({
      error: "Google sign-in isn't set up on the server: GOOGLE_CLIENT_SECRET is missing, COOKIE_SECRET is shorter than 32 characters. See the README.",
    });
  });
});
