const { col, toInvoice, safeId } = require('./db');
const { invoicePdfBuffer } = require('./pdf');
const { sendInvoiceEmail } = require('./email');
const { sendInvoiceWhatsApp } = require('./whatsapp');

const DEFAULT_REMINDERS = {
  enabled: false,
  channel: 'email',
  daysAfterDue: 3,
  cooldownDays: 7,
  lastRunAt: null,
};

async function getReminderSettings() {
  const doc = await col('settings').findOne({ key: 'reminders' });
  return { ...DEFAULT_REMINDERS, ...(doc?.value || {}) };
}

function isoDateDaysAgo(days) {
  return new Date(Date.now() - Math.max(0, Number(days) || 0) * 864e5).toISOString().slice(0, 10);
}

function isInvoiceDueForReminder(inv, cfg, nowMs = Date.now()) {
  if (!inv || !inv.due_date) return false;
  if (!['sent', 'overdue'].includes(inv.status)) return false;
  const dueCutoff = new Date(nowMs - Math.max(0, Number(cfg.daysAfterDue) || 0) * 864e5).toISOString().slice(0, 10);
  if (inv.due_date > dueCutoff) return false;
  if (inv.last_reminded_at) {
    const cooldownMs = Math.max(1, Number(cfg.cooldownDays) || 7) * 864e5;
    if (nowMs - new Date(inv.last_reminded_at).getTime() < cooldownMs) return false;
  }
  return true;
}

async function runDueReminders({ force = false } = {}) {
  const cfg = await getReminderSettings();
  if (!cfg.enabled && !force) return { skipped: true, checked: 0, sent: 0, errors: [] };

  const today = isoDateDaysAgo(0);
  await col('invoices').updateMany(
    { status: { $in: ['sent', 'draft'] }, due_date: { $ne: null, $lt: today } },
    { $set: { status: 'overdue', updated_at: new Date().toISOString() } },
  );

  const candidates = (await col('invoices').find({ status: { $in: ['sent', 'overdue'] }, due_date: { $ne: null } }).toArray()).map(toInvoice);
  const due = candidates.filter((inv) => isInvoiceDueForReminder(inv, cfg));

  let sentCount = 0;
  const errors = [];
  for (const inv of due) {
    const channels = [];
    const pdfBuffer = await invoicePdfBuffer(inv);
    if (cfg.channel === 'email' || cfg.channel === 'both') {
      try { await sendInvoiceEmail(inv, pdfBuffer); channels.push('email'); }
      catch (e) { errors.push(`${inv.number} email: ${e.message}`); }
    }
    if (cfg.channel === 'whatsapp' || cfg.channel === 'both') {
      try {
        const wa = await sendInvoiceWhatsApp(inv, pdfBuffer);
        if (wa?.mode === 'cloud-api') channels.push('whatsapp');
      } catch (e) { errors.push(`${inv.number} whatsapp: ${e.message}`); }
    }
    if (channels.length) {
      const nowIso = new Date().toISOString();
      await col('invoices').updateOne({ _id: safeId(inv.id) }, { $set: { last_reminded_at: nowIso, updated_at: nowIso } });
      await col('activity').insertOne({
        invoice_id: String(inv.id),
        action: 'reminder',
        detail: `Automated reminder sent via ${channels.join(', ')}`,
        created_at: nowIso,
      });
      sentCount += 1;
    }
  }

  const lastRunAt = new Date().toISOString();
  await col('settings').updateOne(
    { key: 'reminders' },
    { $set: { value: { ...cfg, lastRunAt } } },
    { upsert: true },
  );

  return { skipped: false, checked: candidates.length, due: due.length, sent: sentCount, errors, lastRunAt };
}

module.exports = { DEFAULT_REMINDERS, getReminderSettings, isInvoiceDueForReminder, runDueReminders };
