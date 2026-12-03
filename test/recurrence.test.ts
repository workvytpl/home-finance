import test from 'node:test';
import assert from 'node:assert/strict';
import { addDays, classify, dueDate, datesBetween, FREQUENCIES, parseDate } from '../src/recurrence.ts';
import type { Rule } from '../src/recurrence.ts';
import { formatDate } from '../src/money.ts';
import { today } from '../src/people.ts';

const dmy = (s: string) => parseDate(s)!;
const R = (start: string, n: number, unit: Rule['unit'], extra: Partial<Rule> = {}): Rule =>
  ({ start: dmy(start), dayOfMonth: Number(start.slice(0, 2)), n, unit, ...extra });
const first = (r: Rule, count: number) => Array.from({ length: count }, (_, k) => dueDate(r, k)).filter(Boolean).map((d) => formatDate(d!));
const M = (start: string, extra = {}) => R(start, 1, 'month', extra);

// [case number from docs/REMINDERS_PLAN.md 8.1, rule, how many dates to read, expected DD/MM/YYYY list]
const CASES: [number, Rule, number, string[]][] = [
  [1, M('31/01/2027'), 5, ['31/01/2027', '28/02/2027', '31/03/2027', '30/04/2027', '31/05/2027']],
  [2, M('31/01/2028'), 4, ['31/01/2028', '29/02/2028', '31/03/2028', '30/04/2028']],
  [3, M('30/01/2027'), 3, ['30/01/2027', '28/02/2027', '30/03/2027']],
  [4, M('29/01/2027'), 15, ['29/01/2027', '28/02/2027', '29/03/2027', '29/04/2027', '29/05/2027', '29/06/2027', '29/07/2027', '29/08/2027', '29/09/2027', '29/10/2027', '29/11/2027', '29/12/2027', '29/01/2028', '29/02/2028', '29/03/2028']],
  [5, { start: '2027-02-28', dayOfMonth: 31, n: 1, unit: 'month' }, 3, ['28/02/2027', '31/03/2027', '30/04/2027']],
  [6, R('05/03/2026', 3, 'month'), 5, ['05/03/2026', '05/06/2026', '05/09/2026', '05/12/2026', '05/03/2027']],
  [7, R('31/01/2027', 3, 'month'), 5, ['31/01/2027', '30/04/2027', '31/07/2027', '31/10/2027', '31/01/2028']],
  [8, R('10/03/2026', 6, 'month'), 3, ['10/03/2026', '10/09/2026', '10/03/2027']],
  [9, R('31/08/2026', 6, 'month'), 3, ['31/08/2026', '28/02/2027', '31/08/2027']],
  [10, R('01/03/2026', 1, 'year'), 3, ['01/03/2026', '01/03/2027', '01/03/2028']],
  [11, R('29/02/2028', 1, 'year'), 5, ['29/02/2028', '28/02/2029', '28/02/2030', '28/02/2031', '29/02/2032']],
  [12, R('07/12/2026', 1, 'week'), 5, ['07/12/2026', '14/12/2026', '21/12/2026', '28/12/2026', '04/01/2027']],
  [15, R('25/12/2026', 10, 'day'), 4, ['25/12/2026', '04/01/2027', '14/01/2027', '24/01/2027']],
  [16, R('07/12/2026', 2, 'week'), 3, ['07/12/2026', '21/12/2026', '04/01/2027']],
  [17, R('31/12/2026', 2, 'month'), 4, ['31/12/2026', '28/02/2027', '30/04/2027', '30/06/2027']],
  [18, R('29/02/2028', 3, 'year'), 5, ['29/02/2028', '28/02/2031', '28/02/2034', '28/02/2037', '29/02/2040']],
  [19, R('15/12/2026', 1, null), 5, ['15/12/2026']],
  [20, M('31/01/2027', { end: '2027-04-30' }), 9, ['31/01/2027', '28/02/2027', '31/03/2027', '30/04/2027']],
  [21, M('31/01/2027', { end: '2027-04-29' }), 9, ['31/01/2027', '28/02/2027', '31/03/2027']],
];
for (const [no, rule, count, want] of CASES) test(`recurrence case ${no}`, () => assert.deepEqual(first(rule, count), want));

test('recurrence cases 13 and 14: the weekly 15-day window', () => {
  const weekly = R('07/12/2026', 1, 'week');
  const upcoming = (t: string) => datesBetween(weekly, addDays(t, -1), addDays(t, 15)).map(formatDate);
  assert.deepEqual(upcoming('2026-12-07'), ['07/12/2026', '14/12/2026', '21/12/2026']);
  assert.deepEqual(upcoming('2026-12-08'), ['14/12/2026', '21/12/2026']);
});

test('recurrence cases 22 and 23: the India day, from a UTC clock', () => {
  assert.equal(today(new Date('2026-12-31T20:00:00Z')), '2027-01-01');
  assert.equal(today(new Date('2026-12-31T18:29:00Z')), '2026-12-31');
  assert.equal(classify('2027-01-01', '2027-01-01'), 'upcoming'); // due today
  assert.equal(classify('2026-12-31', '2027-01-01'), 'overdue');
});

test('recurrence case 24: window edges', () => {
  assert.equal(classify('2026-12-22', '2026-12-07'), 'upcoming'); // today + 15
  assert.equal(classify('2026-12-23', '2026-12-07'), 'later'); // today + 16
  assert.equal(classify('2026-12-06', '2026-12-07'), 'overdue');
  assert.equal(classify('2026-12-07', '2026-12-07'), 'upcoming');
});

test('recurrence case 25: dates come from the schedule, so late or early completion changes nothing', () => {
  const r = M('10/01/2027');
  const before = first(r, 12);
  // "completing" is not an input to the engine at all: the 10th date is the same however it is asked for
  assert.equal(dueDate(r, 9), '2027-10-10');
  assert.deepEqual(first(r, 12), before);
});

test('presets match the plan, and the engine never loops without end', () => {
  assert.deepEqual(FREQUENCIES.quarterly, { n: 3, unit: 'month' });
  assert.equal(datesBetween(R('01/01/2027', 1, 'day'), '2026-12-31', '2099-01-01', 1000).length, 1000); // cap
  assert.equal(dueDate(R('15/12/2026', 1, null), 1), null);
});

test('DD/MM/YYYY input is checked against the real calendar', () => {
  assert.equal(parseDate('29/02/2028'), '2028-02-29');
  assert.equal(parseDate('3/1/2027'), '2027-01-03');
  for (const bad of ['29/02/2027', '31/04/2026', '00/01/2026', '1/13/2026', '2026-01-01', '', 'x']) assert.equal(parseDate(bad), null, bad);
});
