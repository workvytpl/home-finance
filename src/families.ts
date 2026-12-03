import type { Express, RequestHandler, Response } from 'express';
import type { Db, Pool } from './db.ts';
import { html, icon, Raw } from './views.ts';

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
  page: (res: Response, title: string, body: Raw) => unknown;
  flash: (res: Response, kind: 'ok' | 'err', msg: string) => unknown;
  bad: (res: Response, back: string, msg: string) => void;
  needLogin: RequestHandler;
};

export function registerFamilies(app: Express, { pool, page, flash, bad, needLogin }: Ctx) {
  app.get('/families', needLogin, (_req, res) => {
    const me = res.locals.me, fams: FamilyRow[] = me.families;
    const action = me.isAdmin
      ? html`<form method="post" action="/families/rename"><input name="name" maxlength="80" required value="${me.familyName}" aria-label="Family name"><button>Save name</button></form>`
      : html`<form method="post" action="/families/leave"><p class="muted">You lose access to ${me.familyName}. Your past entries stay, and the owner can add you back.</p><button class="danger">Leave this family</button></form>`;
    page(res, 'My families', html`
<details class="acc top"><summary><span class="muted">Pick the family to work in.</span><span class="chip">${icon('plus')}Create</span></summary><form method="post" action="/family"><label>Family name</label><input name="family" maxlength="80" required placeholder="Our Family">
<label>Your first name</label><input name="name" maxlength="80" required value="${me.name}"><button>Create family</button></form></details>
${fams.map((f) => f.family_id === me.familyId
  ? html`<details class="acc cur"><summary class="fam-row"><div><b>${f.name}</b><div class="muted">${f.is_admin ? 'Owner' : 'Member'} · Current</div></div><span class="chip" role="img" title="${me.isAdmin ? 'Rename family' : 'Leave family'}" aria-label="${me.isAdmin ? 'Rename family' : 'Leave family'}">${icon(me.isAdmin ? 'pencil' : 'leave')}</span></summary>${action}</details>`
  : html`<div class="card fam-row"><div><b>${f.name}</b><div class="muted">${f.is_admin ? 'Owner' : 'Member'}</div></div><form method="post" action="/families/switch"><input type="hidden" name="id" value="${f.family_id}"><button class="sm">Switch</button></form></div>`)}`);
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
