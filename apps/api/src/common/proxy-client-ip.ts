import { createHash, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import type { NextFunction, Request, Response } from 'express';

export const PROXY_SECRET_HEADER = 'x-paysplit-proxy-secret';
export const CLIENT_IP_HEADER = 'x-paysplit-client-ip';

const digest = (v: string) => createHash('sha256').update(v).digest();

/**
 * The browser reaches the API through the web host (Vercel) and then Render's load balancer, so with
 * `trust proxy 1` every request looks like it came from Vercel and per-address rate limits are shared by
 * all users. Trusting two hops instead would let anyone calling the API directly invent an address.
 * So the web host passes the visitor's address with a shared secret, and only then is it believed.
 * Without PROXY_SECRET this does nothing and the last-hop address is used, as before.
 */
export function proxyClientIp(secret: string | undefined) {
  const expected = secret ? digest(secret) : null;
  return (req: Request, _res: Response, next: NextFunction) => {
    const given = req.headers[PROXY_SECRET_HEADER];
    const ip = req.headers[CLIENT_IP_HEADER];
    if (expected && typeof given === 'string' && timingSafeEqual(digest(given), expected) && typeof ip === 'string' && isIP(ip.trim())) {
      Object.defineProperty(req, 'ip', { value: ip.trim(), configurable: true });
    }
    // Never let the secret travel further (logs, handlers).
    delete req.headers[PROXY_SECRET_HEADER];
    delete req.headers[CLIENT_IP_HEADER];
    next();
  };
}
