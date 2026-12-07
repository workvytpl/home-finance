import test from 'node:test';
import assert from 'node:assert/strict';
import { formatDate, formatPaise, parseRupees } from '../src/money.ts';

test('parseRupees gives exact integer paise', () => {
  assert.equal(parseRupees('1,23,456.78'), 12345678);
  assert.equal(parseRupees('₹500'), 50000);
  assert.equal(parseRupees('0.1'), 10);
  assert.equal(parseRupees('19.99'), 1999); // would be 1998.99999 with floats
  assert.equal(parseRupees('-20.5'), -2050);
  assert.equal(parseRupees('-0'), 0);
});

test('parseRupees rejects junk and too many decimals', () => {
  for (const s of ['', 'abc', '1.234', '1..2', '--5', '1e5', '9999999999999999']) assert.equal(parseRupees(s), null);
});

test('formatPaise uses Indian grouping', () => {
  assert.equal(formatPaise(12345678), '₹1,23,456.78');
  assert.equal(formatPaise(5), '₹0.05');
  assert.equal(formatPaise(99999), '₹999.99');
  assert.equal(formatPaise(100000), '₹1,000.00');
  assert.equal(formatPaise(-1234500), '-₹12,345.00');
});

test('₹99,99,99,999.99 survives without rounding', () => {
  assert.equal(parseRupees('99,99,99,999.99'), 99999999999);
  assert.equal(formatPaise(99999999999), '₹99,99,99,999.99');
});

test('formatDate is DD/MM/YYYY', () => assert.equal(formatDate('2026-12-02'), '02/12/2026'));
