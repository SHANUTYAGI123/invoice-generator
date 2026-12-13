const PDFDocument = require('pdfkit');

const fmt = (n, cur) =>
  new Intl.NumberFormat('en-IN', { style: 'currency', currency: cur || 'INR' }).format(n || 0);

function buildDoc(inv) {
  const doc = new PDFDocument({ margin: 50, size: 'A4' });
  const b = inv.business || {};
  const c = inv.customer || {};

  // Header
  let headerX = 50;
  if (typeof b.logo === 'string' && b.logo.startsWith('data:image/')) {
    try {
      const base64 = b.logo.split(',')[1];
      if (base64) {
        doc.image(Buffer.from(base64, 'base64'), 50, 48, { fit: [56, 56] });
        headerX = 116;
      }
    } catch { /* ignore invalid logo */ }
  }
  doc.fontSize(22).fillColor('#1a56db').text(b.name || 'Business', headerX, 50, { width: 270 });
  doc.fontSize(9).fillColor('#555')
    .text(b.address || '', headerX, 78, { width: 270 })
    .text([b.phone && `Phone: ${b.phone}`, b.email && `Email: ${b.email}`, b.gst && `GST: ${b.gst}`].filter(Boolean).join('   '), headerX, 92, { width: 270 });

  doc.fillColor('#111').fontSize(20).text('INVOICE', 400, 50, { align: 'right' });
  doc.fontSize(10).fillColor('#555')
    .text(`No: ${inv.number}`, { align: 'right' })
    .text(`Date: ${inv.issue_date}`, { align: 'right' })
    .text(`Due: ${inv.due_date || '-'}`, { align: 'right' })
    .text(`Status: ${String(inv.status).toUpperCase()}`, { align: 'right' });

  // Bill to
  doc.moveDown(2).fontSize(11).fillColor('#1a56db').text('Bill To');
  doc.fontSize(10).fillColor('#111').text(c.name || '');
  doc.fillColor('#555').text([c.address, c.phone && `Phone: ${c.phone}`, c.email && `Email: ${c.email}`, c.gst && `GST: ${c.gst}`].filter(Boolean).join('\n'));

  // Items table
  const top = doc.y + 20;
  const cols = { desc: 50, qty: 300, rate: 360, tax: 440, amt: 500 };
  doc.moveTo(50, top).lineTo(545, top).strokeColor('#ccc').stroke();
  doc.fontSize(10).fillColor('#555')
    .text('Description', cols.desc, top + 8)
    .text('Qty', cols.qty, top + 8)
    .text('Rate', cols.rate, top + 8, { width: 70, align: 'right' })
    .text('Tax %', cols.tax, top + 8, { width: 50, align: 'right' })
    .text('Amount', cols.amt, top + 8, { width: 60, align: 'right' });
  doc.moveTo(50, top + 24).lineTo(545, top + 24).stroke();

  let y = top + 32;
  doc.fontSize(10).fillColor('#111');
  for (const it of inv.items || []) {
    const desc = it.description || '';
    const lineH = 12;
    const lines = Math.max(1, Math.ceil(doc.widthOfString(desc) / 230));
    const rowH = Math.max(18, lines * lineH + 6);
    if (y + rowH > 700) { doc.addPage(); y = 60; }
    doc.text(desc, cols.desc, y, { width: 230 });
    doc.text(String(it.quantity ?? 1), cols.qty, y, { width: 50 });
    doc.text(fmt(it.rate, inv.currency), cols.rate, y, { width: 70, align: 'right' });
    doc.text(`${it.taxPercent ?? 0}%`, cols.tax, y, { width: 50, align: 'right' });
    doc.text(fmt((it.quantity ?? 1) * (it.rate || 0), inv.currency), cols.amt, y, { width: 60, align: 'right' });
    y += rowH;
  }

  // Totals
  let ty = y + 16;
  const row = (label, val, bold = false) => {
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 12 : 10).fillColor('#111')
      .text(label, 380, ty, { width: 80, align: 'right' })
      .text(fmt(val, inv.currency), 470, ty, { width: 75, align: 'right' });
    ty += bold ? 24 : 16;
  };
  row('Subtotal', inv.subtotal);
  if (inv.tax_total) row('Tax', inv.tax_total);
  if (inv.discount) row('Discount', -inv.discount);
  doc.moveTo(380, ty - 6).lineTo(545, ty - 6).strokeColor('#999').stroke();
  row('Total', inv.total, true);

  // Payment info + notes
  let fy = ty + 16;
  doc.fontSize(9).fillColor('#555');
  if (inv.payment_link) {
    doc.fillColor('#1a56db').text(`Pay online: ${inv.payment_link}`, 50, fy, { width: 495 });
    fy = doc.y + 8;
  }
  if (inv.payment_method || inv.payment_date) {
    doc.fillColor('#555').text(`Payment: ${[inv.payment_method, inv.payment_date].filter(Boolean).join(' on ')}`, 50, fy);
    fy = doc.y + 8;
  }
  if (inv.notes) doc.text(`Notes: ${inv.notes}`, 50, fy, { width: 495 });

  return doc;
}

function invoicePdfBuffer(inv) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    const doc = buildDoc(inv);
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.end();
  });
}

function invoicePdf(inv, res) {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${inv.number}.pdf"`);
  const doc = buildDoc(inv);
  doc.pipe(res);
  doc.end();
}

module.exports = { invoicePdf, invoicePdfBuffer };
