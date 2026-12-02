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
header{background:#fff;border-bottom:3px solid #6BBF59;position:sticky;top:0;z-index:5}.bar{padding:.6rem 1rem;display:flex;align-items:center;gap:.8rem}.bar .wm{flex:1}
.shell{flex:1;display:flex;align-items:stretch}
aside{width:220px;background:#fff;border-right:1px solid #E5E7EB;padding:1rem .6rem;flex-shrink:0}
aside a{display:block;color:#0B2A55;font-weight:600;text-decoration:none;padding:.55rem .8rem;border-radius:8px}
aside a.on{background:#ECF8E9;box-shadow:inset 3px 0 0 #6BBF59}
aside .sec{color:#6B7280;font-size:.72rem;font-weight:700;letter-spacing:.08em;margin:1.2rem .8rem .3rem}
#nav,.burger{display:none}.burger{font-size:1.6rem;color:#0B2A55;cursor:pointer;line-height:1}
details.me{position:relative}summary{list-style:none;cursor:pointer}summary::-webkit-details-marker{display:none}
.av{width:38px;height:38px;border-radius:50%;background:#0B2A55;color:#fff;font-weight:700;display:flex;align-items:center;justify-content:center;border:2px solid #6BBF59}
.menu{position:absolute;right:0;top:46px;background:#fff;border:1px solid #E5E7EB;border-radius:10px;padding:.8rem 1rem;min-width:200px;box-shadow:0 4px 12px rgba(0,0,0,.1)}
.menu button{margin-top:.6rem;width:100%}
@media(max-width:760px){.burger{display:block}aside{display:none;position:fixed;top:62px;left:0;bottom:0;z-index:4;box-shadow:2px 0 8px rgba(0,0,0,.15)}#nav:checked~.shell aside{display:block}}
main{flex:1;min-width:0;max-width:680px;margin:0 auto;padding:1rem}
h1{color:#0B2A55;font-size:1.3rem}h2{color:#0B2A55;font-size:1.05rem;margin-top:1.5rem}
.card{background:#fff;border:1px solid #E5E7EB;border-radius:10px;padding:.8rem 1rem;margin:.6rem 0}
.row{display:flex;justify-content:space-between;gap:.5rem;align-items:center;flex-wrap:wrap}
.muted{color:#6B7280;font-size:.9rem}.neg{color:#B91C1C}
label{display:block;margin:.6rem 0 .2rem;font-weight:600;font-size:.9rem}
input,select{width:100%;padding:.6rem;border:1px solid #E5E7EB;border-radius:8px;font:inherit;background:#fff}
button{background:#0B2A55;color:#fff;border:0;border-radius:8px;padding:.6rem 1rem;font:inherit;font-weight:600;cursor:pointer;margin-top:.8rem}
button.link{background:none;color:#0B2A55;padding:0;margin:0;text-decoration:underline}
main form button:not(.link){width:100%;padding:.75rem 1rem;font-size:1rem}
button.danger{background:#fff;color:#B91C1C;border:1px solid #B91C1C}
form.card button{margin-top:1rem}
a.icon{color:#0B2A55;display:inline-flex;padding:.4rem;border-radius:8px}a.icon:hover{background:#ECF8E9}
.fab{position:fixed;right:1.2rem;bottom:3.4rem;width:56px;height:56px;border-radius:50%;background:#6BBF59;color:#0B2A55;font-size:2rem;font-weight:700;display:flex;align-items:center;justify-content:center;text-decoration:none;box-shadow:0 4px 12px rgba(0,0,0,.25)}
.tag{background:#6BBF59;color:#0B2A55;border-radius:6px;padding:.1rem .5rem;font-size:.8rem;font-weight:600}
.ok{background:#ECF8E9;border:1px solid #6BBF59;padding:.6rem 1rem;border-radius:8px}
.err{background:#FEF2F2;border:1px solid #B91C1C;color:#B91C1C;padding:.6rem 1rem;border-radius:8px}
footer{background:#0B2A55;color:#fff;text-align:center;font-size:.8rem;padding:.4rem}footer b{color:#6BBF59}
form.inline{display:inline}`;

export function layout(me: Me | undefined, title: string, body: Raw, flash?: string, path = ''): string {
  const link = (href: string, label: string) =>
    html`<a href="${href}" class="${(href === '/' ? path === '/' : path.startsWith(href)) ? 'on' : ''}">${label}</a>`;
  const [kind, ...msg] = (flash ?? '').split(':');
  return html`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · HMS</title>
<style>${new Raw(css)}</style></head><body>
<input type="checkbox" id="nav"><header><div class="bar">${me ? new Raw('<label for="nav" class="burger">☰</label>') : ''}${new Raw(wordmark)}${
    me
      ? html`<details class="me"><summary><div class="av">${me.name.trim()[0]!.toUpperCase()}</div></summary>
<div class="menu"><b>${me.name}</b><div class="muted">${me.isAdmin ? 'Owner' : 'Member'}</div>
<form method="post" action="/logout"><button>Log out</button></form></div></details>`
      : ''
  }</div></header>
<div class="shell">${
    me
      ? html`<aside>${link('/', 'Home')}${
          me.isAdmin ? html`<div class="sec">ADMIN</div>${link('/accounts', 'Accounts')}${link('/members', 'Members')}${link('/categories', 'Categories')}` : ''
        }</aside>`
      : ''
  }<main>${flash ? html`<p class="${kind === 'ok' ? 'ok' : 'err'}">${msg.join(':')}</p>` : ''}<h1>${title}</h1>${body}</main></div>
<footer>Developed by <b>VTeamTech</b></footer></body></html>`.s;
}

export function inviteEmail(name: string, link: string): string {
  return html`<div style="font-family:Inter,'Segoe UI',Arial,sans-serif;color:#1F2937;max-width:480px">
<p>${new Raw(wordmark)}</p><p>Hi ${name},</p>
<p>You have been invited to the Home Management System. Open the link to verify your email and set a password. It works for 7 days.</p>
<p><a href="${link}" style="background:#0B2A55;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:600">Accept invite</a></p>
<p style="color:#6B7280;font-size:12px">Developed by VTeamTech</p></div>`.s;
}
