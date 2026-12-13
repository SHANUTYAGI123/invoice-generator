const test = require('node:test');
const assert = require('node:assert/strict');

const { hashPassword, verifyPassword } = require('../auth');
const { computeTotals } = require('../server');
const { toInvoice, safeId } = require('../db');

test('auth: hashPassword and verifyPassword', () => {
  const hash = hashPassword('secret123');
  assert.equal(verifyPassword('secret123', hash), true);
  assert.equal(verifyPassword('wrong', hash), false);
  assert.equal(verifyPassword(undefined, hash), false);
  assert.equal(verifyPassword('', hash), false);
  assert.equal(verifyPassword('secret123', 'malformed'), false);
});

test('computeTotals: calculates subtotal, tax, discount, and total', () => {
  const res = computeTotals({
    items: [
      { description: 'Design', quantity: 2, rate: 1000, taxPercent: 18 },
      { description: 'Hosting', quantity: 1, rate: 500, taxPercent: 0 },
      { description: '   ', quantity: 5, rate: 100, taxPercent: 10 },
    ],
    discount: 100,
  });

  assert.equal(res.items.length, 2);
  assert.equal(res.subtotal, 2500);
  assert.equal(res.tax_total, 360);
  assert.equal(res.discount, 100);
  assert.equal(res.total, 2760);
});

test('computeTotals: clamps negative inputs and excessive discounts to zero', () => {
  const res = computeTotals({
    items: [{ description: 'Item', quantity: -2, rate: 100, taxPercent: -5 }],
    discount: 500,
  });

  assert.equal(res.subtotal, 0);
  assert.equal(res.tax_total, 0);
  assert.equal(res.discount, 500);
  assert.equal(res.total, 0);
});

test('db helpers: toInvoice and safeId', () => {
  assert.equal(toInvoice(null), null);
  const inv = toInvoice({ _id: '507f1f77bcf86cd799439011', number: 'INV-2026-0001' });
  assert.deepEqual(inv, { id: '507f1f77bcf86cd799439011', number: 'INV-2026-0001' });

  const oid = safeId('507f1f77bcf86cd799439011');
  assert.equal(String(oid), '507f1f77bcf86cd799439011');
  assert.equal(safeId('not-an-objectid'), 'not-an-objectid');
});
