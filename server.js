require('dotenv').config();
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const cookieParser = require('cookie-parser');
const { connect, col, toInvoice, nextNumber, invoices, safeId } = require('./db');
const { invoicePdf, invoicePdfBuffer } = require('./pdf');
const { sendInvoiceEmail, isConfigured: smtpConfigured } = require('./email');
const { sendInvoiceWhatsApp } = require('./whatsapp');
const { getReminderSettings, runDueReminders, DEFAULT_REMINDERS } = require('./reminders');
const { hashPassword, verifyPassword, createSession, destroySession, currentUser, requireAuth, requirePage, publicUser } = require('./auth');

const app = express();
app.use(express.json({ limit: '2mb' }));
app.use(cookieParser());
app.use(express.static(path.join(__dirname, 'public')));

const CURRENCIES = [
  'INR','USD','EUR','GBP','AED','SGD','AUD','CAD','JPY','CNY',
  'CHF','SEK','NOK','DKK','HKD','NZD','ZAR','SAR','QAR','KWD',
  'BHD','OMR','JOD','LKR','NPR','BDT','PKR','THB','MYR','PHP','IDR','VND',
];

const round2 = (n) => Math.round(n * 100) / 100;

function csvCell(v) {
  const s = String(v ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function invoicesToCsv(list) {
  const header = ['Number', 'Status', 'Issue Date', 'Due Date', 'Customer', 'Email', 'Phone', 'Currency', 'Subtotal', 'Tax', 'Discount', 'Total', 'Payment Method', 'Payment Date'];
  const rows = (list || []).map((i) => [
    i.number, i.status, i.issue_date, i.due_date || '',
    i.customer?.name || '', i.customer?.email || '', i.customer?.phone || '',
    i.currency || 'INR', i.subtotal ?? 0, i.tax_total ?? 0, i.discount ?? 0, i.total ?? 0,
    i.payment_method || '', i.payment_date || '',
  ].map(csvCell).join(','));
  return [header.join(','), ...rows].join('\r\n');
}

async function envBusiness() {
  const saved = await col('settings').findOne({ key: 'business_profile' });
  const base = saved?.value || {};
  return {
    name: base.name || process.env.BUSINESS_NAME || '',
    address: base.address || process.env.BUSINESS_ADDRESS || '',
    gst: base.gst || process.env.BUSINESS_GST || '',
    phone: base.phone || process.env.BUSINESS_PHONE || '',
    email: base.email || process.env.BUSINESS_EMAIL || '',
    logo: base.logo || '',
  };
}

async function withFallbackLogo(inv) {
  if (!inv || inv.business?.logo) return inv;
  const biz = await envBusiness();
  if (!biz.logo) return inv;
  return { ...inv, business: { ...(inv.business || {}), logo: biz.logo } };
}

function computeTotals(body) {
  const nonNeg = (v) => Math.max(0, Number(v) || 0);
  const items = (body.items || []).map((it) => ({
    description: String(it.description || '').trim(),
    quantity: nonNeg(it.quantity),
    rate: nonNeg(it.rate),
    taxPercent: nonNeg(it.taxPercent),
  })).filter((it) => it.description);
  let subtotal = 0, taxTotal = 0;
  for (const it of items) {
    const base = it.quantity * it.rate;
    subtotal += base;
    taxTotal += base * (it.taxPercent / 100);
  }
  subtotal = round2(subtotal);
  taxTotal = round2(taxTotal);
  const discount = round2(nonNeg(body.discount));
  return {
    items,
    subtotal,
    tax_total: taxTotal,
    total: round2(Math.max(0, subtotal + taxTotal - discount)),
    discount,
  };
}

async function log(invoiceId, action, detail) {
  await col('activity').insertOne({ invoice_id: String(invoiceId), action, detail: detail || '', created_at: new Date().toISOString() });
}

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// ---------- seed admin ----------
async function seed() {
  const email = (process.env.ADMIN_EMAIL || 'admin@invoice.local').toLowerCase();
  if (!(await col('users').findOne({ email }))) {
    await col('users').insertOne({ email, name: 'Admin', pass_hash: hashPassword(process.env.ADMIN_PASSWORD || 'admin123'), created_at: new Date().toISOString() });
    console.log(`Created admin user: ${email} (change the password in Settings)`);
  }
}

// ---------- auth ----------
app.post('/api/auth/signup', wrap(async (req, res) => {
  const { name, email, password } = req.body || {};
  const cleanName = String(name || '').trim();
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanName) return res.status(400).json({ error: 'Name is required' });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) return res.status(400).json({ error: 'Valid email is required' });
  if (typeof password !== 'string' || password.length < 6) {
    return res.status(400).json({ error: 'Password must be at least 6 characters' });
  }
  if (await col('users').findOne({ email: cleanEmail })) {
    return res.status(409).json({ error: 'An account with this email already exists' });
  }
  const { insertedId } = await col('users').insertOne({
    email: cleanEmail,
    name: cleanName,
    pass_hash: hashPassword(password),
    created_at: new Date().toISOString(),
  });
  const user = await col('users').findOne({ _id: insertedId });
  await createSession(user._id, res);
  res.status(201).json({ user: publicUser(user) });
}));

app.post('/api/auth/login', wrap(async (req, res) => {
  const { email, password } = req.body || {};
  const user = await col('users').findOne({ email: String(email || '').toLowerCase() });
  if (!user || !verifyPassword(password, user.pass_hash)) {
    return res.status(401).json({ error: 'Invalid email or password' });
  }
  await createSession(user._id, res);
  res.json({ user: publicUser(user) });
}));

app.post('/api/auth/logout', wrap(async (req, res) => {
  await destroySession(req, res);
  res.json({ ok: true });
}));

app.get('/api/auth/me', wrap(async (req, res) => {
  res.json({ user: await currentUser(req) });
}));

// ---------- meta ----------
app.get('/api/meta', requireAuth, wrap(async (req, res) => {
  res.json({
    currencies: CURRENCIES,
    defaultCurrency: process.env.DEFAULT_CURRENCY || 'INR',
    defaultPaymentLink: process.env.DEFAULT_PAYMENT_LINK || '',
    business: await envBusiness(),
    integrations: {
      email: smtpConfigured(),
      whatsappCloud: !!(process.env.WHATSAPP_PHONE_NUMBER_ID && process.env.WHATSAPP_ACCESS_TOKEN),
      whatsappLink: process.env.WHATSAPP_FALLBACK_LINK !== 'false',
    },
  });
}));

// ---------- invoices ----------
app.get('/api/invoices', requireAuth, wrap(async (req, res) => {
  const { q, status } = req.query;
  const now = new Date().toISOString().slice(0, 10);
  await col('invoices').updateMany(
    { status: { $in: ['sent', 'draft'] }, due_date: { $ne: null, $lt: now } },
    { $set: { status: 'overdue', updated_at: new Date().toISOString() } },
  );
  const list = q || status ? await invoices.search(q, status) : await invoices.list();
  const agg = await col('invoices').aggregate([
    { $group: { _id: null,
      total: { $sum: 1 },
      paid: { $sum: { $cond: [{ $eq: ['$status', 'paid'] }, '$total', 0] } },
      pending: { $sum: { $cond: [{ $in: ['$status', ['sent', 'overdue']] }, '$total', 0] } },
      overdue: { $sum: { $cond: [{ $eq: ['$status', 'overdue'] }, '$total', 0] } },
      draft: { $sum: { $cond: [{ $eq: ['$status', 'draft'] }, '$total', 0] } },
    } },
  ]).toArray();
  res.json({ invoices: list, stats: agg[0] || { total: 0, paid: 0, pending: 0, overdue: 0, draft: 0 } });
}));

app.post('/api/invoices', requireAuth, wrap(async (req, res) => {
  const b = req.body || {};
  const t = computeTotals(b);
  if (!t.items.length) return res.status(400).json({ error: 'At least one item is required' });
  const inv = await invoices.insert({
    number: await nextNumber(),
    status: b.status === 'sent' ? 'sent' : 'draft',
    currency: CURRENCIES.includes(b.currency) ? b.currency : (process.env.DEFAULT_CURRENCY || 'INR'),
    issue_date: b.issue_date || new Date().toISOString().slice(0, 10),
    due_date: b.due_date || null,
    business: { ...(await envBusiness()), ...(b.business || {}) },
    customer: b.customer || {},
    items: t.items,
    subtotal: t.subtotal, tax_total: t.tax_total, total: t.total, discount: t.discount,
    notes: b.notes || null,
    payment_link: b.payment_link || process.env.DEFAULT_PAYMENT_LINK || null,
  });
  await log(inv.id, 'created', `Invoice ${inv.number} created`);
  res.status(201).json(inv);
}));

app.post('/api/invoices/:id/duplicate', requireAuth, wrap(async (req, res) => {
  const src = await invoices.get(req.params.id);
  if (!src) return res.status(404).json({ error: 'Not found' });
  const { id, activity, share_token, ...rest } = src;
  const inv = await invoices.insert({
    ...rest, number: await nextNumber(), status: 'draft',
    issue_date: new Date().toISOString().slice(0, 10),
    payment_method: null, payment_date: null, sent_via: null, share_token: null,
  });
  await log(inv.id, 'created', `Duplicated from ${src.number}`);
  res.status(201).json(inv);
}));

app.get('/api/invoices/export.csv', requireAuth, wrap(async (req, res) => {
  const { q, status } = req.query;
  const list = q || status ? await invoices.search(q, status) : await invoices.list();
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="invoices.csv"');
  res.send(invoicesToCsv(list));
}));

app.get('/api/invoices/:id', requireAuth, wrap(async (req, res) => {
  const inv = await invoices.get(req.params.id);
  if (!inv) return res.status(404).json({ error: 'Not found' });
  inv.activity = await col('activity').find({ invoice_id: inv.id }).sort({ created_at: -1 }).toArray();
  res.json(inv);
}));

app.patch('/api/invoices/:id', requireAuth, wrap(async (req, res) => {
  const existing = await invoices.get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  const b = req.body || {};
  const t = computeTotals(b);
  if (!t.items.length) return res.status(400).json({ error: 'At least one item is required' });
  const inv = await invoices.update(req.params.id, {
    status: ['paid', 'cancelled'].includes(existing.status) ? existing.status : (b.status || existing.status),
    currency: CURRENCIES.includes(b.currency) ? b.currency : existing.currency,
    issue_date: b.issue_date || existing.issue_date,
    due_date: b.due_date ?? existing.due_date,
    business: { ...(await envBusiness()), ...(b.business || {}) },
    customer: b.customer || {},
    items: t.items,
    subtotal: t.subtotal, tax_total: t.tax_total, total: t.total, discount: t.discount,
    notes: b.notes ?? existing.notes,
    payment_link: b.payment_link ?? existing.payment_link,
  });
  await log(inv.id, 'updated', `Invoice ${inv.number} updated`);
  res.json(inv);
}));

app.delete('/api/invoices/:id', requireAuth, wrap(async (req, res) => {
  const inv = await invoices.get(req.params.id);
  if (!inv) return res.status(404).json({ error: 'Not found' });
  await invoices.remove(req.params.id);
  res.json({ ok: true });
}));

app.get('/api/invoices/:id/pdf', requireAuth, wrap(async (req, res) => {
  const inv = await invoices.get(req.params.id);
  if (!inv) return res.status(404).json({ error: 'Not found' });
  invoicePdf(await withFallbackLogo(inv), res);
}));

app.patch('/api/invoices/:id/status', requireAuth, wrap(async (req, res) => {
  const existing = await invoices.get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  const { status, payment_method, payment_date } = req.body || {};
  const allowed = ['draft', 'sent', 'paid', 'overdue', 'cancelled'];
  if (!allowed.includes(status)) return res.status(400).json({ error: `status must be one of ${allowed.join(', ')}` });
  const $set = { status, updated_at: new Date().toISOString() };
  if (status === 'paid') {
    $set.payment_method = payment_method || existing.payment_method || null;
    $set.payment_date = payment_date || new Date().toISOString().slice(0, 10);
  } else {
    $set.payment_method = null;
    $set.payment_date = null;
  }
  await col('invoices').updateOne({ _id: safeId(req.params.id) }, { $set });
  const inv = await invoices.get(req.params.id);
  await log(inv.id, 'status', `Status → ${status}${payment_method ? ` (${payment_method})` : ''}`);
  res.json(inv);
}));

app.patch('/api/invoices/:id/payment-link', requireAuth, wrap(async (req, res) => {
  const existing = await invoices.get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  await col('invoices').updateOne({ _id: safeId(req.params.id) },
    { $set: { payment_link: req.body?.payment_link || null, updated_at: new Date().toISOString() } });
  res.json(await invoices.get(req.params.id));
}));

app.post('/api/invoices/:id/share', requireAuth, wrap(async (req, res) => {
  const inv = await invoices.get(req.params.id);
  if (!inv) return res.status(404).json({ error: 'Not found' });
  let token = inv.share_token;
  if (!token) {
    token = crypto.randomBytes(16).toString('hex');
    await col('invoices').updateOne({ _id: safeId(inv.id) }, { $set: { share_token: token, updated_at: new Date().toISOString() } });
    await log(inv.id, 'shared', 'Public share link created');
  }
  res.json({ token, url: `/share/${token}` });
}));

app.get('/api/public/invoices/:token', wrap(async (req, res) => {
  const doc = await col('invoices').findOne({ share_token: String(req.params.token || '') });
  if (!doc) return res.status(404).json({ error: 'Invoice not found' });
  const inv = toInvoice(doc);
  delete inv.share_token;
  res.json(inv);
}));

app.get('/api/public/invoices/:token/pdf', wrap(async (req, res) => {
  const doc = await col('invoices').findOne({ share_token: String(req.params.token || '') });
  if (!doc) return res.status(404).json({ error: 'Invoice not found' });
  invoicePdf(await withFallbackLogo(toInvoice(doc)), res);
}));

app.post('/api/invoices/:id/send', requireAuth, wrap(async (req, res) => {
  const inv = await invoices.get(req.params.id);
  if (!inv) return res.status(404).json({ error: 'Not found' });
  const channel = req.body?.channel || 'both';
  const results = {};
  const pdfBuffer = await invoicePdfBuffer(await withFallbackLogo(inv));
  if (channel === 'email' || channel === 'both') {
    try { await sendInvoiceEmail(inv, pdfBuffer); results.email = { ok: true }; }
    catch (e) { results.email = { ok: false, error: e.message }; }
  }
  if (channel === 'whatsapp' || channel === 'both') {
    try { results.whatsapp = await sendInvoiceWhatsApp(inv, pdfBuffer); }
    catch (e) { results.whatsapp = { ok: false, error: e.message }; }
  }
  const sent = [];
  if (results.email?.ok) sent.push('email');
  if (results.whatsapp && (results.whatsapp.mode === 'cloud-api' || results.whatsapp.url)) sent.push('whatsapp');
  if (sent.length) {
    await col('invoices').updateOne({ _id: safeId(inv.id) }, {
      $addToSet: { sent_via: { $each: sent } },
      $set: { status: inv.status === 'draft' ? 'sent' : inv.status, updated_at: new Date().toISOString() },
    });
    await log(inv.id, 'sent', `Sent via ${sent.join(', ')}`);
  }
  res.json({ results, invoice: await invoices.get(inv.id) });
}));

// ---------- customers ----------
app.get('/api/customers', requireAuth, wrap(async (req, res) => {
  res.json(await col('customers').find({}).sort({ name: 1 }).toArray());
}));
app.post('/api/customers', requireAuth, wrap(async (req, res) => {
  const c = req.body || {};
  if (!c.name?.trim()) return res.status(400).json({ error: 'Name is required' });
  const r = await col('customers').insertOne({
    name: c.name.trim(), email: c.email || null, phone: c.phone || null,
    address: c.address || null, gst: c.gst || null, created_at: new Date().toISOString(),
  });
  res.status(201).json(await col('customers').findOne({ _id: r.insertedId }));
}));
app.patch('/api/customers/:id', requireAuth, wrap(async (req, res) => {
  const c = req.body || {};
  if (!c.name?.trim()) return res.status(400).json({ error: 'Name is required' });
  const result = await col('customers').updateOne({ _id: safeId(req.params.id) }, { $set: {
    name: c.name.trim(), email: c.email || null, phone: c.phone || null,
    address: c.address || null, gst: c.gst || null,
  } });
  if (!result.matchedCount) return res.status(404).json({ error: 'Not found' });
  res.json(await col('customers').findOne({ _id: safeId(req.params.id) }));
}));
app.delete('/api/customers/:id', requireAuth, wrap(async (req, res) => {
  const result = await col('customers').deleteOne({ _id: safeId(req.params.id) });
  if (!result.deletedCount) return res.status(404).json({ error: 'Not found' });
  res.json({ ok: true });
}));

// ---------- settings ----------
app.get('/api/settings', requireAuth, wrap(async (req, res) => {
  const saved = await col('settings').findOne({ key: 'business_profile' });
  res.json({ business: await envBusiness(), saved: saved?.value || null });
}));
app.put('/api/settings/business', requireAuth, wrap(async (req, res) => {
  const b = req.body || {};
  const logo = typeof b.logo === 'string' && /^data:image\/(png|jpeg|jpg);base64,[A-Za-z0-9+/=]+$/.test(b.logo)
    ? b.logo : '';
  await col('settings').updateOne({ key: 'business_profile' }, { $set: { value: {
    name: b.name || '', address: b.address || '', gst: b.gst || '',
    phone: b.phone || '', email: b.email || '', logo,
  } } }, { upsert: true });
  res.json({ business: await envBusiness() });
}));
app.post('/api/settings/password', requireAuth, wrap(async (req, res) => {
  const { current, next } = req.body || {};
  const user = await col('users').findOne({ email: req.user.email });
  if (!verifyPassword(current, user.pass_hash)) return res.status(400).json({ error: 'Current password is wrong' });
  if (!next || next.length < 6) return res.status(400).json({ error: 'New password must be at least 6 characters' });
  await col('users').updateOne({ _id: user._id }, { $set: { pass_hash: hashPassword(next) } });
  res.json({ ok: true });
}));

app.get('/api/settings/reminders', requireAuth, wrap(async (req, res) => {
  res.json(await getReminderSettings());
}));

app.put('/api/settings/reminders', requireAuth, wrap(async (req, res) => {
  const b = req.body || {};
  const current = await getReminderSettings();
  const channel = ['email', 'whatsapp', 'both'].includes(b.channel) ? b.channel : DEFAULT_REMINDERS.channel;
  const value = {
    ...current,
    enabled: Boolean(b.enabled),
    channel,
    daysAfterDue: Math.max(0, Math.min(90, Number(b.daysAfterDue) || 0)),
    cooldownDays: Math.max(1, Math.min(90, Number(b.cooldownDays) || 7)),
  };
  await col('settings').updateOne({ key: 'reminders' }, { $set: { value } }, { upsert: true });
  res.json(value);
}));

app.post('/api/reminders/run', requireAuth, wrap(async (req, res) => {
  res.json(await runDueReminders({ force: true }));
}));

// ---------- pages ----------
const pages = {
  '/': 'dashboard.html',
  '/invoices': 'invoices.html',
  '/invoices/new': 'invoice-form.html',
  '/invoice': 'invoice.html',
  '/customers': 'customers.html',
  '/settings': 'settings.html',
};
for (const [route, file] of Object.entries(pages)) {
  app.get(route, requirePage, (req, res) => res.sendFile(path.join(__dirname, 'public', file)));
}
app.get(['/login', '/signup'], (req, res) => {
  currentUser(req).then((u) => {
    if (u) return res.redirect('/');
    res.sendFile(path.join(__dirname, 'public', 'login.html'));
  });
});
app.get('/share/:token', (req, res) => res.sendFile(path.join(__dirname, 'public', 'share.html')));
app.get('*', (req, res) => res.redirect('/'));

app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: err.message || 'Server error' });
});

const PORT = process.env.PORT || 3000;
if (require.main === module) {
  (async () => {
    await connect();
    await seed();
    app.listen(PORT, () => console.log(`Invoice generator running at http://localhost:${PORT} (MongoDB: ${process.env.MONGODB_DB || 'invoicer'})`));
    setTimeout(() => runDueReminders().catch((e) => console.error('Reminder error:', e.message)), 15000).unref();
    setInterval(() => runDueReminders().catch((e) => console.error('Reminder error:', e.message)), 6 * 3600 * 1000).unref();
  })().catch((e) => { console.error('Failed to start:', e); process.exit(1); });
}

module.exports = { app, computeTotals, invoicesToCsv };
