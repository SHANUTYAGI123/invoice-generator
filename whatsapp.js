// WhatsApp delivery. Two modes:
//  1. Cloud API (Meta) — automatic send, requires WHATSAPP_PHONE_NUMBER_ID + WHATSAPP_ACCESS_TOKEN
//  2. wa.me deep link — manual fallback when API keys aren't configured

const fmt = (n, cur) =>
  new Intl.NumberFormat('en-IN', { style: 'currency', currency: cur || 'INR' }).format(n || 0);

function invoiceMessage(inv) {
  const b = inv.business || {};
  const lines = [
    `*Invoice ${inv.number}*`,
    `From: ${b.name || ''}`,
    '',
    `Amount: *${fmt(inv.total, inv.currency)}*`,
    inv.due_date ? `Due date: ${inv.due_date}` : null,
    inv.payment_link ? `Pay here: ${inv.payment_link}` : null,
    '',
    'Thank you for your business!',
  ].filter(Boolean);
  return lines.join('\n');
}

function waMeLink(phone, message) {
  const digits = (phone || '').replace(/\D/g, '');
  return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
}

async function sendViaCloudApi(inv, pdfBuffer) {
  const { WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_ACCESS_TOKEN, WHATSAPP_API_VERSION = 'v21.0', WHATSAPP_FROM_NUMBER } = process.env;
  if (!WHATSAPP_PHONE_NUMBER_ID || !WHATSAPP_ACCESS_TOKEN) {
    throw new Error('WhatsApp Cloud API not configured (set WHATSAPP_PHONE_NUMBER_ID and WHATSAPP_ACCESS_TOKEN in .env)');
  }
  const to = (inv.customer?.phone || '').replace(/\D/g, '');
  if (!to) throw new Error('Customer has no phone number');

  const base = `https://graph.facebook.com/${WHATSAPP_API_VERSION}/${WHATSAPP_PHONE_NUMBER_ID}/messages`;
  const headers = { Authorization: `Bearer ${WHATSAPP_ACCESS_TOKEN}`, 'Content-Type': 'application/json' };

  // 1. Text message with invoice summary + payment link
  const textRes = await fetch(base, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to,
      type: 'text',
      text: { body: invoiceMessage(inv), preview_url: false },
    }),
  });
  if (!textRes.ok) throw new Error(`WhatsApp API error: ${await textRes.text()}`);

  // 2. PDF document (Cloud API requires a publicly reachable media URL or upload;
  //    we upload the PDF to Meta's media endpoint first)
  const form = new FormData();
  form.append('messaging_product', 'whatsapp');
  form.append('file', new Blob([pdfBuffer], { type: 'application/pdf' }), `${inv.number}.pdf`);
  form.append('type', 'application/pdf');

  const mediaRes = await fetch(`https://graph.facebook.com/${WHATSAPP_API_VERSION}/${WHATSAPP_PHONE_NUMBER_ID}/media`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${WHATSAPP_ACCESS_TOKEN}` },
    body: form,
  });
  const media = await mediaRes.json();
  if (!media.id) throw new Error(`WhatsApp media upload failed: ${JSON.stringify(media)}`);

  const docRes = await fetch(base, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to,
      type: 'document',
      document: {
        id: media.id,
        filename: `${inv.number}.pdf`,
        caption: `Invoice ${inv.number} — ${fmt(inv.total, inv.currency)}${inv.payment_link ? `\nPay here: ${inv.payment_link}` : ''}`,
      },
    }),
  });
  if (!docRes.ok) throw new Error(`WhatsApp document send failed: ${await docRes.text()}`);

  return { mode: 'cloud-api', to };
}

// Returns either {mode:'cloud-api'} or {mode:'link', url}
async function sendInvoiceWhatsApp(inv, pdfBuffer) {
  const cloudConfigured = !!(process.env.WHATSAPP_PHONE_NUMBER_ID && process.env.WHATSAPP_ACCESS_TOKEN);
  if (cloudConfigured) return sendViaCloudApi(inv, pdfBuffer);
  if (process.env.WHATSAPP_FALLBACK_LINK === 'false') throw new Error('WhatsApp not configured');
  return { mode: 'link', url: waMeLink(inv.customer?.phone, invoiceMessage(inv)) };
}

module.exports = { sendInvoiceWhatsApp, waMeLink, invoiceMessage };
