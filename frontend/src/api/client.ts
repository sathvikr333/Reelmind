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
*/
export const API_URL = (import.meta.env.VITE_API_URL ?? 'http://localhost:8000').replace(/\/+$/, '');

/** "/movies" -> "<API_URL>/movies". Joined as text: `new URL('/movies', base)`
    would drop a base path like /api, and can't take a relative base at all. */
export function apiUrl(path: string): URL {
  return new URL(API_URL + path, window.location.origin);
}

/** A non-2xx response. `status` lets callers treat 404 as "not found". */
export class ApiError extends Error {
  readonly status: number;
  readonly detail: unknown;

  constructor(status: number, message: string, detail?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.detail = detail;
  }
}

type Params = Record<string, string | number | null | undefined>;

// ---------- the access token (memory only) ----------

let accessToken: string | null = null;
const expiredListeners = new Set<() => void>();

export function setAccessToken(token: string | null): void {
  accessToken = token;
}

/** Called when the session can't be renewed (e.g. revoked elsewhere). */
export function onSessionExpired(listener: () => void): () => void {
  expiredListeners.add(listener);
  return () => expiredListeners.delete(listener);
}

export interface AuthResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
  user: { id: number; username: string; email: string; created_at: string };
}

// Several requests can fail with 401 at the same moment (the token expired
// for all of them). They share ONE refresh call: two parallel refreshes
// would send the same cookie twice, and the server treats a reused refresh
// token as possible theft.
let refreshing: Promise<AuthResponse | null> | null = null;

/** Swap the refresh cookie for a new access token; null if not signed in. */
export function refreshSession(): Promise<AuthResponse | null> {
  refreshing ??= (async () => {
    try {
      const response = await fetch(apiUrl('/auth/refresh'), { method: 'POST', credentials: 'include' });
      if (!response.ok) {
        setAccessToken(null);
        return null;
      }
      const body = (await response.json()) as AuthResponse;
      setAccessToken(body.access_token);
      return body;
    } catch {
      return null; // server unreachable: stay signed out for now
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

// ---------- requests ----------

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  params?: Params;
  body?: unknown;
}

async function send(path: string, { method = 'GET', params = {}, body }: RequestOptions): Promise<Response> {
  const url = apiUrl(path);
  for (const [key, value] of Object.entries(params)) {
    if (value !== null && value !== undefined && value !== '') url.searchParams.set(key, String(value));
  }
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;

  return fetch(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: 'include',
  });
}

/** Any request. Throws ApiError on a non-2xx answer; 204 returns undefined. */
export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  // fetch() only rejects on network failure (server down, CORS refused); an
  // HTTP error like 404 or 500 still "succeeds", so check response.ok.
  let response = await send(path, options);

  // An expired access token: renew it and try this request once more.
  if (response.status === 401 && accessToken && !path.startsWith('/auth/')) {
    const renewed = await refreshSession();
    if (renewed) {
      response = await send(path, options);
    } else {
      expiredListeners.forEach((listener) => listener());
    }
  }

  if (!response.ok) {
    const detail: unknown = await response.json().then((b: { detail?: unknown }) => b.detail).catch(() => undefined);
    const message = typeof detail === 'string' ? detail : `${options.method ?? 'GET'} ${path} failed with ${response.status}`;
    throw new ApiError(response.status, message, detail);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

/** GET a path with query parameters; empty values are left out of the URL. */
export function apiGet<T>(path: string, params: Params = {}): Promise<T> {
  return apiRequest<T>(path, { params });
}
