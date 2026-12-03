import type { Express, RequestHandler, Response } from 'express';
import type { Db, Pool } from './db.ts';
import { chip, field, group, html, icon, Raw } from './views.ts';
import type { Ui2 } from './views.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type FamilyRow = { family_id: string; name: string; is_admin: boolean };
export const myFamilies = async (raw: Db | Pool, userId: string): Promise<FamilyRow[]> =>
  (await raw.query('select * from my_families($1)', [userId])).rows;

/** Makes `familyId` the active family of this login, only if the person is an active member there. */
export async function switchFamily(raw: Db | Pool, userId: string, sessionHash: string, familyId: string): Promise<boolean> {
  if (!UUID.test(familyId) || !(await myFamilies(raw, userId)).some((f) => f.family_id === familyId)) return false;
  await raw.query('update sessions set family_id = $1 where token_hash = $2', [familyId, sessionHash]);
  await raw.query('update users set last_family_id = $1 where id = $2', [familyId, userId]);
  return true;
}

export async function renameFamily(raw: Db | Pool, userId: string, familyId: string, name: string): Promise<boolean> {
  const n = name.trim().slice(0, 80);
  return !!n && UUID.test(familyId) && (await raw.query('select rename_family($1, $2, $3) ok', [userId, familyId, n])).rows[0].ok;
}

/** A member leaves the active family (history stays). The owner cannot. */
export async function leaveFamily(familyDb: Db, userId: string): Promise<boolean> {
  return !!(await familyDb.query('update members set active = false where user_id = $1 and active and not is_admin returning id', [userId])).rowCount;
}

type Ctx = {
  pool: Db;
  page: (res: Response, title: string, body: Raw, ui2?: Ui2) => unknown;
  flash: (res: Response, kind: 'ok' | 'err', msg: string) => unknown;
  bad: (res: Response, back: string, msg: string) => void;
  needLogin: RequestHandler;
};

export function registerFamilies(app: Express, { pool, page, flash, bad, needLogin }: Ctx) {
  app.get('/families', needLogin, (_req, res) => {
    const me = res.locals.me, fams: FamilyRow[] = me.families;
    page(res, 'My families', html`<details class="dsc"><summary class="btn sec">${icon('plus')}Create a family</summary><form method="post" action="/family"><section class="sect">${field({ id: 'family', label: 'Family name' }, html`<input id="family" name="family" maxlength="80" required placeholder="Our Family" autocomplete="off">`)}
${field({ id: 'fname', label: 'Your first name' }, html`<input id="fname" name="name" maxlength="80" required value="${me.name}">`)}<button class="btn">Create family</button></section></form></details>
<p class="hint2">Pick the family to work in.</p>
${group(fams.map((f) => f.family_id === me.familyId
  ? html`<div class="lrow cur"><div class="top"><span class="t1">${f.name}</span><span class="tags">${chip('Current', 'navy')}</span></div><div class="t2">${f.is_admin ? 'Owner' : 'Member'}</div>
${me.isAdmin
  ? html`<details class="dsc2"><summary>Rename family</summary><form method="post" action="/families/rename">${field({ id: 'fam_name', label: 'Family name' }, html`<input id="fam_name" name="name" maxlength="80" required value="${me.familyName}">`)}<button class="btn sec">Save name</button></form></details>`
  : html`<details class="dsc2"><summary>Leave this family</summary><form method="post" action="/families/leave"><p class="hint2">You lose access to ${me.familyName}. Your past entries stay, and the owner can add you back.</p><button class="btn danger">Leave this family</button></form></details>`}</div>`
  : html`<div class="lrow acc"><div class="who2"><span class="t1">${f.name}</span><div class="t2">${f.is_admin ? 'Owner' : 'Member'}</div></div><form method="post" action="/families/switch"><input type="hidden" name="id" value="${f.family_id}"><button class="btn sec sm" aria-label="Switch to ${f.name}">Switch</button></form></div>`))}`, { form: true });
  });

  app.post('/families/switch', needLogin, async (req, res) => {
    const me = res.locals.me;
    if (!(await switchFamily(pool, me.userId, res.locals.sessionHash, String(req.body.id ?? '')))) return bad(res, '/', 'You are not a member of that family.');
    res.redirect('/');
  });

  app.post('/families/rename', needLogin, async (req, res) => {
    const me = res.locals.me;
    if (!(await renameFamily(pool, me.userId, me.familyId, String(req.body.name ?? '')))) return bad(res, '/families', 'Only the owner can rename the family, and the name cannot be empty.');
    flash(res, 'ok', 'Family renamed.');
    res.redirect('/families');
  });

  app.post('/families/leave', needLogin, async (_req, res) => {
    if (!(await leaveFamily(pool, res.locals.me.userId))) return bad(res, '/families', 'The owner cannot leave the family.');
    flash(res, 'ok', 'You left the family.');
    res.redirect('/'); // the login check then moves them to another family, or the welcome page
  });
}
