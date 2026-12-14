// CSRF protection: every POST must come from our own pages (Origin/Referer check) and carry a secret form token.
// The token is derived from the sid cookie (signed in) or from a plain "csrf" cookie (not signed in yet), so nothing is stored.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { empty, layout } from './views.ts';

export const csrfToken = (key: string) => createHmac('sha256', 'veedupay-csrf-v1').update(key).digest('base64url');

const cookie = (req: Request, name: string) => {
  const m = new RegExp(`(?:^|;\\s*)${name}=([^;]*)`).exec(req.headers.cookie ?? '');
  try { return m ? decodeURIComponent(m[1]!) : undefined; } catch { return undefined; }
};
const keyOf = (req: Request) => cookie(req, 'sid') || cookie(req, 'csrf');

const sameSite = (value: string | undefined, req: Request, appOrigin: string) => {
  try { const u = new URL(value!); return u.origin === appOrigin || u.host === req.headers.host; } catch { return false; }
};
const tokenOk = (req: Request) => {
  const key = keyOf(req), got = String(req.body?._csrf ?? '');
  if (!key) return false;
  const a = Buffer.from(csrfToken(key)), b = Buffer.from(got);
  return a.length === b.length && timingSafeEqual(a, b);
};
const refuse = (res: Response) =>
  void res.status(403).send(layout(undefined, 'Page expired', empty('This page expired or did not come from VeeduPay.', 'Go back, reload the page and try again. Nothing was saved.', { href: '/', label: 'Go to Home' })));

/** Must run after the form-body parser. Adds the token to every POST form in HTML replies and checks every POST. */
export function csrfGuard(appUrl: string) {
  const appOrigin = new URL(appUrl).origin, secure = appUrl.startsWith('https');
  return (req: Request, res: Response, next: NextFunction) => {
    let key = keyOf(req);
    if (!key) { // not signed in and no cookie yet: give this browser one (set for the forms in this very reply)
      key = randomBytes(24).toString('base64url');
      res.cookie('csrf', key, { httpOnly: true, sameSite: 'lax', secure, maxAge: 86400_000 });
      req.headers.cookie = `${req.headers.cookie ? req.headers.cookie + '; ' : ''}csrf=${key}`;
    }
    const token = csrfToken(key), send = res.send.bind(res);
    res.send = ((body: unknown) => {
      const type = String(res.get('Content-Type') ?? 'text/html');
      return send(typeof body === 'string' && type.includes('html')
        ? body.replace(/<form\b[^>]*\bmethod=["']?post["']?[^>]*>/gi, (f) => `${f}<input type="hidden" name="_csrf" value="${token}">`) : body);
    }) as typeof res.send;
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
    const origin = req.headers.origin, referer = req.headers.referer;
    if (origin !== undefined ? !sameSite(origin, req, appOrigin) : referer !== undefined && !sameSite(referer, req, appOrigin)) return refuse(res);
    // The photo form is multipart: its fields are only readable after the upload step, so that route calls checkToken itself.
    if (!String(req.headers['content-type'] ?? '').startsWith('multipart/') && !tokenOk(req)) return refuse(res);
    next();
  };
}

/** The form token for this browser, for a page that must send it in the address (a multipart form is checked before its body is read). */
export const tokenFor = (req: Request) => { const k = keyOf(req); return k ? csrfToken(k) : ''; };
/** For the multipart route, before any of the body is stored: the token in the address (?_csrf=). */
export const checkQueryToken = (req: Request, res: Response, next: NextFunction) => {
  const key = keyOf(req), got = typeof req.query?._csrf === 'string' ? req.query._csrf : '';
  const a = Buffer.from(key ? csrfToken(key) : ''), b = Buffer.from(got);
  return key && a.length === b.length && timingSafeEqual(a, b) ? next() : refuse(res);
};

/** For the multipart route: run after the upload has been read. */
export const checkToken = (req: Request, res: Response, next: NextFunction) => (tokenOk(req) ? next() : refuse(res));
