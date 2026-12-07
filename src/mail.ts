export type Mailer = (to: string, subject: string, html: string) => Promise<void>;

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

/** Zoho when its three secrets are set. Otherwise: outside production the email is printed to the console (local sign-up); in production sending fails, nothing is printed (links are secrets). */
export function chooseMailer(env: Env, f: typeof fetch = fetch): Mailer {
  if (env.ZOHO_CLIENT_ID && env.ZOHO_CLIENT_SECRET && env.ZOHO_REFRESH_TOKEN) {
    console.log('Email: sending through Zoho Mail');
    return zohoMailer(env, f);
  }
  if (env.NODE_ENV === 'production') {
    console.log('Email: Zoho not configured, emails will fail');
    return async () => {
      throw new Error('Email is not configured (Zoho)');
    };
  }
  console.log('Email: Zoho not configured, emails are printed to this console');
  return async (to, subject, html) => {
    console.log(`\n--- Email to ${to} | ${subject}\n${html}\n---`);
  };
}
