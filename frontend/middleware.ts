/// <reference types="node" />
/*
  Runs on Vercel for every /api/* request, before it goes to the API. Not part
  of the website's own code.

  1. The API limits sign-in attempts per visitor, so it must know the visitor's
     address. All it would see is Vercel's. This passes the address on, with a
     secret that proves the header was written here and not by a visitor.
     Set PROXY_SECRET (32+ random characters) in Vercel, and the same value in
     Render. Without it nothing is passed on and the API uses what it sees.

  2. Which API? Production uses the address in vercel.json. Every other
     deployment (staging, the preview of a pull request) must never touch real
     people's data, so it needs an API_ORIGIN of its own, and without one it has
     no API at all. See docs/OPERATIONS.md, "Staging".
*/
import { ipAddress, next, rewrite } from '@vercel/functions';

export const config = { matcher: '/api/:path*' };

const SECRET_HEADER = 'x-reelmind-proxy';
const IP_HEADER = 'x-reelmind-client-ip';

export default function middleware(request: Request): Response {
  const headers = new Headers(request.headers);
  // Whatever a visitor put in these themselves never gets through.
  headers.delete(SECRET_HEADER);
  headers.delete(IP_HEADER);
  const secret = process.env.PROXY_SECRET;
  const ip = ipAddress(request);
  if (secret && ip) {
    headers.set(SECRET_HEADER, secret);
    headers.set(IP_HEADER, ip);
  }

  const origin = process.env.API_ORIGIN;
  if (origin) {
    const { pathname, search } = new URL(request.url);
    // Joined as text: `new URL('//evil.example', origin)` would go elsewhere.
    const target = `${origin.replace(/\/+$/, '')}/${pathname.replace(/^\/api\/*/, '')}${search}`;
    return rewrite(target, { request: { headers } });
  }
  if (process.env.VERCEL_ENV === 'preview') {
    const body = { detail: 'This preview has no API. Set API_ORIGIN for it in Vercel.', code: 'no_api' };
    return new Response(JSON.stringify(body), {
      status: 503,
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    });
  }
  return next({ request: { headers } });
}
