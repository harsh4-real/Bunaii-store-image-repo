// Razorpay calls this after an order is PAID. It emails the customer and the store.
// Netlify settings needed: RAZORPAY_WEBHOOK_SECRET, GMAIL_APP_PASSWORD
import { createHmac, timingSafeEqual } from 'node:crypto';
import { connect } from 'node:tls';

const STORE = 'bunaiistore@gmail.com';

export default async (req) => {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });

  const raw = await req.text();
  const secret = (process.env.RAZORPAY_WEBHOOK_SECRET || '').trim();
  const expected = Buffer.from(createHmac('sha256', secret).update(raw).digest('hex'));
  const given = Buffer.from(req.headers.get('x-razorpay-signature') || '');
  if (!secret || expected.length !== given.length || !timingSafeEqual(expected, given))
    return new Response('Bad signature', { status: 400 });

  try {
    const { event, payload } = JSON.parse(raw);
    if (event !== 'order.paid') return new Response('Ignored');
    const order = payload.order.entity;
    const payment = payload.payment.entity;
    const n = order.notes || {};
    if (!n.email || !n.items_1) return new Response('Not a website order');

    await sendMail(buildEmails(order, payment, n));
    return new Response('Emails sent');
  } catch (err) {
    console.error('razorpay-webhook failed:', err);
    return new Response('Failed', { status: 500 }); // Razorpay will try again later
  }
};

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const money = (paise) => '₹' + (paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 });

function buildEmails(order, payment, n) {
  let text = '';
  for (let i = 1; n['items_' + i]; i++) text += n['items_' + i];

  const cell = 'padding:8px;border-bottom:1px solid #eee';
  const rows = text.split('\n').map((line) => {
    const m = line.match(/^(\d+) x (.*) \(#[^)]*\) @ Rs ([\d.]+)$/);
    if (!m) return `<tr><td style="${cell}" colspan="3">${esc(line)}</td></tr>`;
    const [, qty, name, price] = m;
    return `<tr><td style="${cell}">${esc(name)}</td><td style="${cell}" align="center">${qty}</td><td style="${cell}" align="right">${money(qty * price * 100)}</td></tr>`;
  }).join('');

  const shipping = 9900;
  const when = new Date((payment.created_at || order.created_at) * 1000).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });

  const details = `
    <p><b>Order ID:</b> ${esc(order.id)}<br><b>Payment ID:</b> ${esc(payment.id)}<br>
    <b>Paid by:</b> ${esc(payment.method)}<br><b>Date:</b> ${esc(when)} IST</p>
    <table style="width:100%;border-collapse:collapse">
      <tr><th style="${cell}" align="left">Item</th><th style="${cell}">Qty</th><th style="${cell}" align="right">Amount</th></tr>
      ${rows}
      <tr><td style="${cell}" colspan="2">Subtotal</td><td style="${cell}" align="right">${money(order.amount - shipping)}</td></tr>
      <tr><td style="${cell}" colspan="2">Shipping (All India)</td><td style="${cell}" align="right">${money(shipping)}</td></tr>
      <tr><td style="${cell}" colspan="2"><b>Total paid</b></td><td style="${cell}" align="right"><b>${money(payment.amount)}</b></td></tr>
    </table>`;
  const address = `${esc(n.name)}<br>${esc(n.address)}<br>${esc(n.city)} - ${esc(n.pincode)}<br>Mobile: ${esc(n.phone)}`;
  const wrap = (body) => `<div style="font-family:Arial,sans-serif;max-width:600px;margin:auto;color:#2f241b;line-height:1.5">${body}</div>`;

  return [
    {
      to: STORE,
      replyTo: n.email,
      subject: `New paid order: Rs ${payment.amount / 100} from ${n.name}`,
      html: wrap(`<h2>New paid order</h2><p><b>${esc(n.name)}</b> paid <b>${money(payment.amount)}</b>.</p>
        ${details}<h3>Customer details</h3><p>${address}<br>Email: ${esc(n.email)}</p>`),
    },
    {
      to: n.email,
      replyTo: STORE,
      subject: `Your Bunaii Store order is confirmed (${order.id})`,
      html: wrap(`<h2>Thank you for your order!</h2><p>Dear ${esc(n.name)},</p>
        <p>We have received your payment of <b>${money(payment.amount)}</b> and your order is confirmed.</p>
        ${details}<h3>Delivery address</h3><p>${address}</p>
        <p>Questions? Reply to this email or WhatsApp us on +91 92442 77935.</p>
        <p>Warm regards,<br>Team Bunaii Store</p>`),
    },
  ];
}

// Minimal Gmail sender (SMTP over TLS), so no extra packages are needed.
async function sendMail(mails) {
  const password = (process.env.GMAIL_APP_PASSWORD || '').replace(/\s/g, '');
  if (!password) throw new Error('GMAIL_APP_PASSWORD is not set');

  const socket = connect({ host: 'smtp.gmail.com', port: 465, servername: 'smtp.gmail.com' });
  socket.setEncoding('utf8');
  socket.setTimeout(8000, () => socket.destroy(new Error('Gmail timed out')));

  let buffer = '';
  let waiting;
  let failure;
  const check = () => {
    if (!waiting) return;
    const done = buffer.match(/^(\d{3}) .*\r\n/m); // the last line of a reply has a space after the code
    if (failure) waiting.reject(failure);
    else if (done) { buffer = ''; waiting.resolve(done[0]); }
    else return;
    waiting = null;
  };
  socket.on('data', (d) => { buffer += d; check(); });
  socket.on('error', (e) => { failure = e; check(); });
  socket.on('close', () => { failure ||= new Error('Gmail closed the connection'); check(); });

  const say = async (line, code) => {
    const reply = new Promise((resolve, reject) => { waiting = { resolve, reject }; check(); });
    if (line !== null) socket.write(line + '\r\n');
    const text = await reply;
    if (!text.startsWith(code)) throw new Error('Gmail said: ' + text.trim());
  };
  const b64 = (s) => Buffer.from(s).toString('base64');
  const clean = (address) => {
    if (!/^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/.test(address)) throw new Error('Invalid email address');
    return address;
  };

  try {
    await say(null, '220');
    await say('EHLO bunaii.store', '250');
    await say('AUTH PLAIN ' + b64(`\0${STORE}\0${password}`), '235');
    for (const m of mails) {
      await say(`MAIL FROM:<${STORE}>`, '250');
      await say(`RCPT TO:<${clean(m.to)}>`, '250');
      await say('DATA', '354');
      await say([
        `From: Bunaii Store <${STORE}>`,
        `To: <${m.to}>`,
        `Reply-To: <${clean(m.replyTo)}>`,
        `Subject: =?UTF-8?B?${b64(m.subject)}?=`,
        `Date: ${new Date().toUTCString()}`,
        'MIME-Version: 1.0',
        'Content-Type: text/html; charset=UTF-8',
        'Content-Transfer-Encoding: base64',
        '',
        b64(m.html).replace(/.{76}/g, '$&\r\n'),
        '.',
      ].join('\r\n'), '250');
    }
    socket.end('QUIT\r\n');
  } finally {
    setTimeout(() => socket.destroy(), 500).unref();
  }
}
