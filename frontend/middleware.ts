/// <reference types="node" />
/*
  Runs on Vercel, before /api/* is forwarded to the API (vercel.json). Not
  part of the website's own code.

  The API limits sign-in attempts per visitor, so it must know the visitor's
  address. All it would see is Vercel's. This passes the address on, together
  with a secret that proves the header was written here and not by a visitor.

  Set PROXY_SECRET (32+ random characters) in Vercel, and the same value in
  Render. Without it nothing is passed on and the API uses what it sees itself.
*/
import { ipAddress, next } from '@vercel/functions';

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
  return next({ request: { headers } });
}
