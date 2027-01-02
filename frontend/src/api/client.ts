/*
  The one place that talks HTTP to the FastAPI backend.

  The base URL comes from VITE_API_URL (frontend/.env.local), so a deployed
  build can point somewhere else; locally it defaults to uvicorn's port. It
  may be a full URL ("https://api.example.com") or a path on this site
  ("/api"): in production the host (vercel.json) forwards /api/* to the
  API, so the browser only ever talks to its own origin.
  Vite only exposes env variables that start with VITE_, and anything exposed
  ends up in the browser bundle: never put a secret in one.

  Signed-in requests:
  - The ACCESS token lives only in this module's memory (not localStorage),
    so a malicious script on the page has nowhere to read it from, and it is
    gone when the tab closes.
  - The REFRESH token is an httpOnly cookie the browser sends to /auth/* on
    its own; JavaScript never sees it. `credentials: 'include'` is what lets
    the browser send and store that cookie on a cross-origin request.
  - When a request comes back 401, we refresh once and retry it once.
  - Only a 401 from /auth/refresh means "signed out". A network error, 5xx or
    429 means the server is unavailable: the session is kept and retried.
*/
import { storage } from '../utils/storage';
export const API_URL = (import.meta.env.VITE_API_URL ?? 'http://localhost:8000').replace(/\/+$/, '');

/** "/movies" -> "<API_URL>/movies". Joined as text: `new URL('/movies', base)`
    would drop a base path like /api, and can't take a relative base at all. */
export function apiUrl(path: string): URL {
  return new URL(API_URL + path, window.location.origin);
}

/** One field of a 422 that the server refused, and its (technical) reason. */
export interface FieldIssue {
  field: string;
  message: string;
}

/** What only some errors have: how long to wait after a 429, the bad fields of a 422. */
interface ErrorExtras {
  retryAfter?: number;
  issues?: FieldIssue[];
}

/** A non-2xx response. `status` lets callers treat 404 as "not found".
    status 0 = no answer at all (our timeout). */
export class ApiError extends Error {
  readonly status: number;
  readonly detail: unknown;
  readonly code: string | undefined;
  readonly requestId: string | undefined;
  /** Seconds, from the Retry-After header. */
  readonly retryAfter: number | undefined;
  readonly issues: FieldIssue[];

  constructor(
    status: number,
    message: string,
    detail?: unknown,
    code?: string,
    requestId?: string,
    { retryAfter, issues = [] }: ErrorExtras = {},
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.detail = detail;
    this.code = code;
    this.requestId = requestId;
    this.retryAfter = retryAfter;
    this.issues = issues;
  }
}

type Params = Record<string, string | number | null | undefined>;

interface ErrorBody {
  detail?: unknown;
  code?: string;
  request_id?: string;
  errors?: FieldIssue[];
}

// Long, because the free API host can take most of a minute to wake up.
export const REQUEST_TIMEOUT_MS = 60_000;
const RETRY_DELAY_MS = 1_000;
const SUPERSEDED_DELAY_MS = 250;
const SUPERSEDED_RETRIES = 2;

/** fetch() plus reading the body, both inside one time limit. */
async function timedFetch(url: URL, init: RequestInit): Promise<{ status: number; ok: boolean; body: unknown; headers: Headers }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    const text = response.status === 204 ? '' : await response.text();
    let body: unknown;
    try {
      body = text ? JSON.parse(text) : undefined;
    } catch {
      if (response.ok) throw new ApiError(response.status, 'The server sent an unreadable answer.');
    }
    return { status: response.status, ok: response.ok, body, headers: response.headers };
  } catch (error) {
    if (controller.signal.aborted) throw new ApiError(0, 'The server took too long to answer.', undefined, 'timeout');
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

// ---------- the session: access token and whose it is (memory only) ----------

// Not a secret, just a hint: "this browser has a session cookie, try to
// restore it". Guests skip the refresh call (and its expected 401) entirely.
export const SESSION_HINT = 'reelmind.hasSession';

export interface AuthResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
  user: {
    id: number;
    username: string;
    email: string;
    created_at: string;
    display_name?: string | null;
    avatar_url?: string | null;
    email_verified?: boolean;
  };
}

export type RefreshResult =
  | { status: 'ok'; session: AuthResponse }
  | { status: 'unauthenticated' }
  | { status: 'unavailable' };

export type SessionEvent =
  | { type: 'refreshed'; session: AuthResponse }
  | { type: 'expired' }
  | { type: 'unavailable' };

let accessToken: string | null = null;
let sessionUserId: number | null = null;
// Goes up on every sign-in and sign-out, so a refresh that was already on its
// way can tell that its answer belongs to a session that is over.
let epoch = 0;
let refreshing: Promise<RefreshResult> | null = null;
const listeners = new Set<(event: SessionEvent) => void>();
const accountListeners = new Set<() => void>();

/** Every change of who is signed in goes through here. */
function setAccount(token: string | null, userId: number | null): void {
  accessToken = token;
  if (userId === sessionUserId) return;
  sessionUserId = userId;
  accountListeners.forEach((listener) => listener());
}

/** Another account, or none (see getSessionUserId). Not for a renewed token. */
export function onAccountChange(listener: () => void): () => void {
  accountListeners.add(listener);
  return () => accountListeners.delete(listener);
}

export function startSession(token: string, userId: number): void {
  epoch++;
  refreshing = null;
  setAccount(token, userId);
}

export function endSession(): void {
  epoch++;
  refreshing = null;
  setAccount(null, null);
}

export function getSessionUserId(): number | null {
  return sessionUserId;
}

/** What refreshing found out: renewed, over (e.g. revoked), or unreachable. */
export function onSession(listener: (event: SessionEvent) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const emit = (event: SessionEvent) => listeners.forEach((listener) => listener(event));

/** One tab at a time may change the refresh cookie (where the browser can
    enforce that; elsewhere the server's 409 covers the race). */
export function withRefreshLock<T>(run: () => Promise<T>): Promise<T> {
  return navigator.locks ? (navigator.locks.request('reelmind-refresh', run) as Promise<T>) : run();
}

async function requestRefresh(): Promise<RefreshResult> {
  try {
    for (let attempt = 0; ; attempt++) {
      const { status, ok, body } = await timedFetch(apiUrl('/auth/refresh'), {
        method: 'POST',
        credentials: 'include',
      });
      if (ok) return { status: 'ok', session: body as AuthResponse };
      if (status === 401) return { status: 'unauthenticated' };
      // Another tab refreshed first: its new cookie is (or is about to be) in
      // the jar, so asking again works.
      const superseded = status === 409 && (body as ErrorBody | undefined)?.code === 'refresh_superseded';
      if (!superseded || attempt >= SUPERSEDED_RETRIES) return { status: 'unavailable' };
      await new Promise((resolve) => setTimeout(resolve, SUPERSEDED_DELAY_MS));
    }
  } catch {
    return { status: 'unavailable' }; // network error or timeout
  }
}

// Several requests can fail with 401 at the same moment (the token expired
// for all of them). They share ONE refresh call: two parallel refreshes
// would send the same cookie twice, and the server treats a reused refresh
// token as possible theft.

/** Swap the refresh cookie for a new access token. */
export function refreshSession(): Promise<RefreshResult> {
  if (refreshing) return refreshing;
  const startedIn = epoch;
  const run = withRefreshLock(requestRefresh).then((result): RefreshResult => {
    // Signed out or in again while we waited: this answer is out of date.
    if (epoch !== startedIn) return { status: 'unavailable' };
    refreshing = null;
    if (result.status === 'ok') {
      setAccount(result.session.access_token, result.session.user.id);
      emit({ type: 'refreshed', session: result.session });
    } else if (result.status === 'unauthenticated') {
      endSession();
      storage.remove(SESSION_HINT);
      emit({ type: 'expired' });
    } else {
      emit({ type: 'unavailable' });
    }
    return result;
  });
  refreshing = run;
  return run;
}

// ---------- requests ----------

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  params?: Params;
  /** Sent as JSON; a Blob (a picture) is sent as it is. */
  body?: unknown;
  /** Let the browser finish sending it even if the page is closed. */
  keepalive?: boolean;
  /** Makes a POST safe to repeat: see utils/idempotency.ts. */
  idempotencyKey?: string;
}

function send(path: string, { method = 'GET', params = {}, body, keepalive, idempotencyKey }: RequestOptions) {
  const url = apiUrl(path);
  for (const [key, value] of Object.entries(params)) {
    if (value !== null && value !== undefined && value !== '') url.searchParams.set(key, String(value));
  }
  const headers: Record<string, string> = { Accept: 'application/json' };
  const isFile = body instanceof Blob;
  if (body !== undefined) headers['Content-Type'] = isFile ? body.type : 'application/json';
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;

  return timedFetch(url, {
    method,
    headers,
    body: body === undefined ? undefined : isFile ? body : JSON.stringify(body),
    credentials: 'include',
    keepalive,
  });
}

/*
  A dropped connection (fetch throws a TypeError) or a proxy that couldn't
  reach the API (502, 504) is usually over in a second: ask once more. Only
  where a repeat does no harm: a GET, or a write with an idempotency key.
  Not after our own timeout (you waited long enough) or a 503 (the API itself
  said "not now").
*/
async function sendPatiently(path: string, options: RequestOptions): ReturnType<typeof send> {
  const repeatable = (options.method ?? 'GET') === 'GET' || options.idempotencyKey !== undefined;
  const owner = sessionUserId;
  const first = await send(path, options).catch((error: unknown) => {
    if (repeatable && error instanceof TypeError) return error;
    throw error;
  });
  const failed = first instanceof TypeError || first.status === 502 || first.status === 504;
  if (repeatable && failed) {
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
    // Never under another account. (A guest who was just signed in is fine.)
    if (owner === null || owner === sessionUserId) return send(path, options);
  }
  if (first instanceof TypeError) throw first;
  return first;
}

// These start or end a session themselves, or run while holding the refresh
// lock: a refresh in the middle would be wrong (or wait for itself).
const NO_REFRESH = new Set([
  '/auth/login',
  '/auth/login/two-factor',
  '/auth/register',
  '/auth/logout',
  '/auth/logout-all',
  '/auth/password',
  '/me/two-factor/enable',
]);

/** Any request. Throws ApiError on a non-2xx answer; 204 returns undefined. */
export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  return (await request(path, options)).body as T;
}

/** DELETE something that can be taken back: returns the id for api/undo.ts
    (null when there was nothing to delete). */
export async function apiDelete(path: string): Promise<string | null> {
  return (await request(path, { method: 'DELETE' })).headers.get('X-Undo-Id');
}

async function request(path: string, options: RequestOptions) {
  const owner = sessionUserId;
  const usedToken = accessToken;
  // fetch() only rejects on network failure (server down, CORS refused); an
  // HTTP error like 404 or 500 still "succeeds", so check response.ok.
  let response = await sendPatiently(path, options);

  // An expired access token: renew it and try this request once more.
  if (response.status === 401 && usedToken && !NO_REFRESH.has(path)) {
    // Someone else may have renewed it while this request was out.
    const renewed = accessToken === usedToken ? await refreshSession() : null;
    if (renewed?.status === 'unavailable') {
      throw new ApiError(503, 'Can’t reach the server right now. Please try again.', undefined, 'session_unavailable');
    }
    if (renewed?.status !== 'unauthenticated') {
      // Never replay under another account: it was not their click.
      if (sessionUserId !== owner) {
        throw new ApiError(401, 'Your session changed. Please try again.', undefined, 'session_changed');
      }
      response = await send(path, options);
    }
  }

  if (!response.ok) {
    const error = (response.body ?? {}) as ErrorBody;
    const message =
      typeof error.detail === 'string' ? error.detail : `${options.method ?? 'GET'} ${path} failed with ${response.status}`;
    const requestId = error.request_id ?? response.headers.get('X-Request-ID') ?? undefined;
    throw new ApiError(response.status, message, error.detail, error.code, requestId, {
      retryAfter: Number(response.headers.get('Retry-After')) || undefined,
      issues: Array.isArray(error.errors) ? error.errors : [],
    });
  }
  return response;
}

/** GET a path with query parameters; empty values are left out of the URL. */
export function apiGet<T>(path: string, params: Params = {}): Promise<T> {
  return apiRequest<T>(path, { params });
}
