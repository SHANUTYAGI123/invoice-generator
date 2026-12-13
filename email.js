const nodemailer = require('nodemailer');

function transporter() {
  if (!process.env.SMTP_USER || !process.env.SMTP_PASS) return null;
  return nodemailer.createTransport({
    host: process.env.SMTP_HOST || 'smtp.gmail.com',
    port: parseInt(process.env.SMTP_PORT || '587', 10),
    secure: parseInt(process.env.SMTP_PORT || '587', 10) === 465,
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
  });
}

const fmt = (n, cur) =>
  new Intl.NumberFormat('en-IN', { style: 'currency', currency: cur || 'INR' }).format(n || 0);

async function sendInvoiceEmail(inv, pdfBuffer) {
  const t = transporter();
  if (!t) throw new Error('SMTP not configured (set SMTP_USER and SMTP_PASS in .env)');
  if (!inv.customer?.email) throw new Error('Customer has no email address');

  const b = inv.business || {};
  const text = [
    `Hello ${inv.customer.name || ''},`,
    '',
    `Please find attached invoice ${inv.number} for ${fmt(inv.total, inv.currency)}.`,
    inv.due_date ? `Payment due by: ${inv.due_date}` : null,
    inv.payment_link ? `Pay online: ${inv.payment_link}` : null,
    '',
    `- ${b.name || ''}`,
  ].filter(Boolean).join('\n');

  await t.sendMail({
    from: process.env.SMTP_FROM || process.env.SMTP_USER,
    to: inv.customer.email,
    subject: `Invoice ${inv.number} — ${fmt(inv.total, inv.currency)}`,
    text,
    attachments: [{
      filename: `${inv.number}.pdf`,
      content: pdfBuffer,
      contentType: 'application/pdf',
    }],
  });
}

module.exports = { sendInvoiceEmail, isConfigured: () => !!(process.env.SMTP_USER && process.env.SMTP_PASS) };
