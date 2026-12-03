import net from 'node:net';

export type Mailer = (to: string, subject: string, html: string) => Promise<void>;

/** Tiny SMTP sender for the local test inbox (Mailpit). Used when Zoho is not configured. */
export function smtpMailer(host: string, port: number): Mailer {
  return (to, subject, html) =>
    new Promise((resolve, reject) => {
      const sock = net.connect(port, host);
      let buf = '';
      let waiting: ((code: number) => void) | null = null;
      sock.on('data', (d) => {
        buf += d.toString();
        for (const line of buf.split('\r\n')) {
          if (/^\d{3} /.test(line)) {
            buf = '';
            waiting?.(Number(line.slice(0, 3)));
          }
        }
      });
      sock.on('error', reject);
      const expect = (ok: number) =>
        new Promise<void>((res, rej) => {
          waiting = (code) => (code === ok ? res() : rej(new Error(`SMTP ${code}`)));
        });
      const say = async (line: string, ok: number) => {
        const p = expect(ok);
        sock.write(line + '\r\n');
        await p;
      };
      (async () => {
        await expect(220);
        await say('EHLO hms', 250);
        await say('MAIL FROM:<no-reply@hms.local>', 250);
        await say(`RCPT TO:<${to}>`, 250);
        await say('DATA', 354);
        const body = Buffer.from(html).toString('base64').replace(/(.{76})/g, '$1\r\n');
        await say(
          [
            'From: VeeduPay <no-reply@hms.local>',
            `To: ${to}`,
            `Subject: =?UTF-8?B?${Buffer.from(subject).toString('base64')}?=`,
            'MIME-Version: 1.0',
            'Content-Type: text/html; charset=utf-8',
            'Content-Transfer-Encoding: base64',
            '',
            body,
            '.',
          ].join('\r\n'),
          250,
        );
        await say('QUIT', 221);
        sock.end();
        resolve();
      })().catch((e) => {
        sock.destroy();
        reject(e);
      });
    });
}

type Env = Record<string, string | undefined>;

/**
 * Sends through the Zoho Mail API (India data centre) with a Self Client refresh token.
 * The short-lived access token is cached until shortly before it expires. Secrets are never logged.
 * `f` is only swapped in by tests.
 */
export function zohoMailer(env: Env, f: typeof fetch = fetch): Mailer {
  const { ZOHO_CLIENT_ID: id, ZOHO_CLIENT_SECRET: secret, ZOHO_REFRESH_TOKEN: refresh } = env;
  const from = env.ZOHO_FROM ?? 'info@vteamtech.in';
  const fromName = `VeeduPay <${from}>`; // shows as "VeeduPay" in the inbox; account lookup below still uses the bare address
  let token = '';
  let expires = 0;
  let accountId = env.ZOHO_ACCOUNT_ID ?? '';
  const call = async (url: string, init: RequestInit) => {
    const r = await f(url, init);
    if (!r.ok) throw new Error(`Zoho ${init.method ?? 'GET'} ${new URL(url).pathname} failed: HTTP ${r.status}`);
    return (await r.json()) as any;
  };
  const auth = async () => {
    if (token && Date.now() < expires) return { authorization: `Zoho-oauthtoken ${token}` };
    const q = new URLSearchParams({ grant_type: 'refresh_token', client_id: id!, client_secret: secret!, refresh_token: refresh! });
    const j = await call(`https://accounts.zoho.in/oauth/v2/token?${q}`, { method: 'POST' });
    if (!j.access_token) throw new Error(`Zoho token refresh failed: ${j.error ?? 'no access_token'}`);
    token = j.access_token;
    expires = Date.now() + (Number(j.expires_in) || 3600) * 1000 - 60_000;
    return { authorization: `Zoho-oauthtoken ${token}` };
  };
  return async (to, subject, html) => {
    const h = await auth();
    if (!accountId) {
      const j = await call('https://mail.zoho.in/api/accounts', { headers: h });
      const a = (j.data ?? []).find((x: any) => x.primaryEmailAddress === from || x.mailboxAddress === from) ?? j.data?.[0];
      if (!a?.accountId) throw new Error('Zoho: no mail account found for this token');
      accountId = String(a.accountId);
    }
    await call(`https://mail.zoho.in/api/accounts/${accountId}/messages`, {
      method: 'POST',
      headers: { ...h, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ fromAddress: fromName, toAddress: to, subject, content: html, mailFormat: 'html' }),
    });
  };
}

/** Zoho when its three secrets are set, otherwise the local test inbox. */
export function chooseMailer(env: Env, f: typeof fetch = fetch): Mailer {
  if (env.ZOHO_CLIENT_ID && env.ZOHO_CLIENT_SECRET && env.ZOHO_REFRESH_TOKEN) {
    console.log('Email: sending through Zoho Mail');
    return zohoMailer(env, f);
  }
  console.log('Email: Zoho not configured, using the local test inbox');
  return smtpMailer(env.SMTP_HOST ?? 'mailpit', Number(env.SMTP_PORT ?? '1025'));
}
