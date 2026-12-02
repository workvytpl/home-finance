export class Raw {
  s: string;
  constructor(s: string) {
    this.s = s;
  }
}
export const esc = (v: unknown): string =>
  String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Template tag: interpolated values are HTML-escaped; nested html`` and arrays pass through. */
export function html(strings: TemplateStringsArray, ...vals: unknown[]): Raw {
  const part = (v: unknown): string =>
    v instanceof Raw ? v.s : Array.isArray(v) ? v.map(part).join('') : esc(v ?? '');
  return new Raw(strings.reduce((out, s, i) => out + s + (i < vals.length ? part(vals[i]) : ''), ''));
}

export const wordmark = `<span class="wm"><span style="color:#0B2A55">vteam</span><span style="color:#6BBF59">tech</span></span>`;

export type Me = { userId: string; memberId: string; name: string; isAdmin: boolean };

const css = `
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;flex-direction:column;font-family:Inter,'Segoe UI',Arial,sans-serif;color:#1F2937;background:#F9FAFB;line-height:1.4}
.wm{font-weight:800;letter-spacing:-.5px;font-size:1.4rem}
header{background:#fff;border-bottom:3px solid #6BBF59}.bar{max-width:640px;margin:0 auto;padding:.8rem 1rem;display:flex;flex-wrap:wrap;gap:.4rem 1rem;align-items:center}
nav{display:flex;gap:1rem;flex:1;flex-wrap:wrap}nav a{color:#0B2A55;font-weight:600;text-decoration:none}
main{width:100%;max-width:640px;margin:0 auto;padding:1rem;flex:1}
h1{color:#0B2A55;font-size:1.3rem}h2{color:#0B2A55;font-size:1.05rem;margin-top:1.5rem}
.card{background:#fff;border:1px solid #E5E7EB;border-radius:10px;padding:.8rem 1rem;margin:.6rem 0}
.row{display:flex;justify-content:space-between;gap:.5rem;align-items:center;flex-wrap:wrap}
.muted{color:#6B7280;font-size:.9rem}.neg{color:#B91C1C}
label{display:block;margin:.6rem 0 .2rem;font-weight:600;font-size:.9rem}
input,select{width:100%;padding:.6rem;border:1px solid #E5E7EB;border-radius:8px;font:inherit;background:#fff}
button{background:#0B2A55;color:#fff;border:0;border-radius:8px;padding:.6rem 1rem;font:inherit;font-weight:600;cursor:pointer;margin-top:.8rem}
button.link{background:none;color:#0B2A55;padding:0;margin:0;text-decoration:underline}
.tag{background:#6BBF59;color:#0B2A55;border-radius:6px;padding:.1rem .5rem;font-size:.8rem;font-weight:600}
.ok{background:#ECF8E9;border:1px solid #6BBF59;padding:.6rem 1rem;border-radius:8px}
.err{background:#FEF2F2;border:1px solid #B91C1C;color:#B91C1C;padding:.6rem 1rem;border-radius:8px}
footer{background:#0B2A55;color:#fff;text-align:center;font-size:.85rem;padding:1rem}footer b{color:#6BBF59}
form.inline{display:inline}`;

export function layout(me: Me | undefined, title: string, body: Raw, flash?: string): string {
  const [kind, ...msg] = (flash ?? '').split(':');
  return html`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · HMS</title>
<style>${new Raw(css)}</style></head><body>
<header><div class="bar">${new Raw(wordmark)}${
    me
      ? html`<nav><a href="/">Home</a>${
          me.isAdmin
            ? html`<a href="/accounts">Accounts</a><a href="/members">Members</a><a href="/categories">Categories</a>`
            : ''
        }</nav><form class="inline" method="post" action="/logout"><button class="link">Log out (${me.name})</button></form>`
      : ''
  }</div></header>
<main>${flash ? html`<p class="${kind === 'ok' ? 'ok' : 'err'}">${msg.join(':')}</p>` : ''}<h1>${title}</h1>${body}</main>
<footer>Developed by <b>VTeamTech</b></footer></body></html>`.s;
}

export function inviteEmail(name: string, link: string): string {
  return html`<div style="font-family:Inter,'Segoe UI',Arial,sans-serif;color:#1F2937;max-width:480px">
<p>${new Raw(wordmark)}</p><p>Hi ${name},</p>
<p>You have been invited to the Home Management System. Open the link to verify your email and set a password. It works for 7 days.</p>
<p><a href="${link}" style="background:#0B2A55;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:600">Accept invite</a></p>
<p style="color:#6B7280;font-size:12px">Developed by VTeamTech</p></div>`.s;
}
