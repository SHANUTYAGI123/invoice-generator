const test = require('node:test');
const assert = require('node:assert/strict');

const { hashPassword, verifyPassword } = require('../auth');
const { computeTotals, invoicesToCsv } = require('../server');
const { toInvoice, safeId } = require('../db');
const { invoicePdfBuffer } = require('../pdf');
const { isInvoiceDueForReminder } = require('../reminders');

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

test('invoicesToCsv: formats rows and escapes commas/quotes', () => {
  const csv = invoicesToCsv([{
    number: 'INV-2026-0001',
    status: 'sent',
    issue_date: '2026-12-01',
    due_date: '2026-12-10',
    customer: { name: 'Acme, "Inc"', email: 'a@acme.test', phone: '999' },
    currency: 'INR',
    subtotal: 1000,
    tax_total: 180,
    discount: 0,
    total: 1180,
  }]);
  const lines = csv.split('\r\n');
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^Number,Status,Issue Date/);
  assert.ok(lines[1].includes('"Acme, ""Inc"""'));
});

test('reminders: isInvoiceDueForReminder respects status, daysAfterDue, and cooldown', () => {
  const now = new Date('2026-12-13T12:00:00Z').getTime();
  const cfg = { daysAfterDue: 3, cooldownDays: 7 };

  assert.equal(isInvoiceDueForReminder({ status: 'overdue', due_date: '2026-12-09' }, cfg, now), true);
  assert.equal(isInvoiceDueForReminder({ status: 'sent', due_date: '2026-12-12' }, cfg, now), false);
  assert.equal(isInvoiceDueForReminder({ status: 'paid', due_date: '2026-12-01' }, cfg, now), false);
  assert.equal(
    isInvoiceDueForReminder({ status: 'overdue', due_date: '2026-12-01', last_reminded_at: '2026-12-10T00:00:00Z' }, cfg, now),
    false,
  );
  assert.equal(
    isInvoiceDueForReminder({ status: 'overdue', due_date: '2026-12-01', last_reminded_at: '2026-12-01T00:00:00Z' }, cfg, now),
    true,
  );
});

test('pdf: invoicePdfBuffer generates a valid PDF even with invalid logo data', async () => {
  const buf = await invoicePdfBuffer({
    number: 'INV-2026-0001',
    status: 'draft',
    issue_date: '2026-12-13',
    currency: 'INR',
    business: { name: 'Test Co', logo: 'data:image/png;base64,notvalid' },
    customer: { name: 'Client' },
    items: [{ description: 'Work', quantity: 1, rate: 100, taxPercent: 0 }],
    subtotal: 100,
    tax_total: 0,
    discount: 0,
    total: 100,
  });
  assert.equal(buf.subarray(0, 5).toString('utf8'), '%PDF-');
});
