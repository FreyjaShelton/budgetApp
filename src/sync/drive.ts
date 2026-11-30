import { DEFAULT_ID, DEFAULT_NAME, OPEN_BUDGET_ID, driveFileName, idFromDriveFileName, listBudgets } from '../budgets';
import { GOOGLE_CLIENT_ID } from '../config';
import type { Envelope } from './crypto';

/**
 * Minimal Google Drive client for the hidden per-app folder ("appDataFolder"), one file per budget.
 * The drive.appdata scope can't see or touch any of the user's other Drive files.
 * Sign-in uses Google Identity Services' code flow. The server (worker/auth.ts) keeps the
 * long-lived refresh token in an HttpOnly cookie and hands out short-lived (1 hour) access tokens,
 * which are only held in memory here. Drive requests go straight from the browser to Google.
 */

const SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
const API = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';

export class AuthError extends Error {}

export interface RemoteMeta {
  id: string;
  /** Increments on every change; used to detect concurrent writes. */
  version: string;
}

interface CodeResponse {
  code?: string;
  error?: string;
  error_description?: string;
}

declare global {
  interface Window {
    google?: {
      accounts: {
        oauth2: {
          initCodeClient(config: {
            client_id: string;
            scope: string;
            ux_mode: 'popup';
            callback: (resp: CodeResponse) => void;
            error_callback?: (err: { type: string; message?: string }) => void;
          }): { requestCode(): void };
        };
      };
    };
  }
}

let gis: Promise<void> | null = null;

/** Load Google's sign-in script ahead of time so the sign-in popup opens straight from a click. */
export function preloadGoogle(): Promise<void> {
  if (window.google?.accounts) return Promise.resolve();
  gis ??= new Promise<void>((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => {
      gis = null;
      reject(new Error("Couldn't load Google sign-in. Check your connection."));
    };
    document.head.appendChild(s);
  });
  return gis;
}

let cached: { token: string; exp: number } | null = null;
let refreshing: Promise<string | null> | null = null;
/** Bumped on sign-in and sign-out, so a slower renewal started earlier can't undo them. */
let generation = 0;

interface AuthReply {
  access_token?: string;
  expires_in?: number;
  error?: string;
}

async function authRequest(path: 'exchange' | 'token' | 'signout', body?: object): Promise<{ status: number; data: AuthReply }> {
  try {
    const r = await fetch(`/api/auth/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XmlHttpRequest' },
      body: body ? JSON.stringify(body) : undefined,
    });
    // Not JSON means something else answered, e.g. a login page in front of the site.
    return { status: r.status, data: (await r.json()) as AuthReply };
  } catch {
    throw new Error("Couldn't reach the sign-in service. Check your connection, or reload the page.");
  }
}

function remember(data: AuthReply): string {
  cached = { token: data.access_token!, exp: Date.now() + Number(data.expires_in) * 1000 };
  return cached.token;
}

async function renew(): Promise<string | null> {
  const started = generation;
  const { status, data } = await authRequest('token');
  if (started !== generation) return cached?.token ?? null;
  if (status === 401) return null;
  if (status !== 200 || !data.access_token) throw new Error(data.error || `Google sign-in error ${status}.`);
  return remember(data);
}

/**
 * A valid access token, renewed without a popup if needed. null means the user has to sign in;
 * throws if that couldn't be determined (e.g. offline).
 */
export function getToken(): Promise<string | null> {
  if (cached && cached.exp > Date.now() + 60_000) return Promise.resolve(cached.token);
  refreshing ??= renew().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

/** Forget the access token (e.g. Drive rejected it). The next getToken() fetches a new one. */
export function clearToken() {
  cached = null;
}

/** Forget this browser's Google sign-in. */
export async function signOut(): Promise<void> {
  generation++;
  refreshing = null;
  clearToken();
  const { status, data } = await authRequest('signout');
  if (status !== 200) throw new Error(data.error || `Google sign-out error ${status}.`);
}

/** Opens Google's consent popup. Must be called from a click handler. */
export async function signIn(): Promise<string> {
  await preloadGoogle();
  const code = await new Promise<string>((resolve, reject) => {
    const client = window.google!.accounts.oauth2.initCodeClient({
      client_id: GOOGLE_CLIENT_ID,
      scope: SCOPE,
      ux_mode: 'popup',
      callback: (resp) => {
        if (resp.error || !resp.code) return reject(new Error(resp.error_description || resp.error || 'Google sign-in failed.'));
        resolve(resp.code);
      },
      error_callback: (err) =>
        reject(
          new Error(
            err.type === 'popup_closed'
              ? 'The Google sign-in window was closed.'
              : err.type === 'popup_failed_to_open'
                ? 'Your browser blocked the Google sign-in popup. Allow popups for this site and try again.'
                : err.message || 'Google sign-in failed.',
          ),
        ),
    });
    client.requestCode();
  });
  const { status, data } = await authRequest('exchange', { code });
  if (status !== 200 || !data.access_token) throw new Error(data.error || `Google sign-in error ${status}.`);
  generation++;
  refreshing = null;
  return remember(data);
}

async function api(token: string, url: string, init: RequestInit = {}): Promise<Response> {
  const r = await fetch(url, { ...init, headers: { Authorization: `Bearer ${token}`, ...init.headers } });
  if (r.status === 401) {
    clearToken();
    throw new AuthError('Google sign-in expired.');
  }
  if (!r.ok) throw new Error(`Google Drive error ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return r;
}

/** The open budget's file. */
export async function findFile(token: string): Promise<RemoteMeta | null> {
  const q = encodeURIComponent(`name='${driveFileName(OPEN_BUDGET_ID)}' and trashed=false`);
  const r = await api(token, `${API}?spaces=appDataFolder&q=${q}&fields=files(id,version)&orderBy=modifiedTime desc&pageSize=1`);
  const j = (await r.json()) as { files?: RemoteMeta[] };
  return j.files?.[0] ?? null;
}

export interface DriveBudget {
  id: string;
  name: string;
  modified: string;
}

/** Every budget that has a synced copy in Drive. */
export async function listBudgetFiles(token: string): Promise<DriveBudget[]> {
  const q = encodeURIComponent('trashed=false');
  const r = await api(token, `${API}?spaces=appDataFolder&q=${q}&fields=files(name,description,modifiedTime)&orderBy=modifiedTime desc&pageSize=100`);
  const j = (await r.json()) as { files?: { name: string; description?: string; modifiedTime: string }[] };
  const out = new Map<string, DriveBudget>();
  for (const f of j.files ?? []) {
    const id = idFromDriveFileName(f.name);
    // Newest first, so keep the first one seen for each budget.
    if (id && !out.has(id)) out.set(id, { id, name: f.description || (id === DEFAULT_ID ? DEFAULT_NAME : 'Unnamed budget'), modified: f.modifiedTime });
  }
  return [...out.values()];
}

export async function getMeta(token: string, id: string): Promise<RemoteMeta> {
  return (await api(token, `${API}/${id}?fields=id,version`)).json();
}

export async function download(token: string, id: string): Promise<Envelope> {
  return (await api(token, `${API}/${id}?alt=media`)).json();
}

export async function createFile(token: string, content: Envelope): Promise<RemoteMeta> {
  const boundary = `budget${crypto.getRandomValues(new Uint32Array(2)).join('')}`;
  const budgetName = listBudgets().find((b) => b.id === OPEN_BUDGET_ID)?.name;
  // The description holds the budget's name (not encrypted), so other devices can list it.
  const meta = { name: driveFileName(OPEN_BUDGET_ID), description: budgetName, parents: ['appDataFolder'], mimeType: 'application/json' };
  const body =
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n` +
    `--${boundary}\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(content)}\r\n--${boundary}--`;
  const r = await api(token, `${UPLOAD}?uploadType=multipart&fields=id,version`, {
    method: 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body,
  });
  return r.json();
}

export async function updateFile(token: string, id: string, content: Envelope): Promise<RemoteMeta> {
  const r = await api(token, `${UPLOAD}/${id}?uploadType=media&fields=id,version`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(content),
  });
  return r.json();
}

export async function deleteFile(token: string, id: string): Promise<void> {
  await api(token, `${API}/${id}`, { method: 'DELETE' });
}
