// Creates a Razorpay order. The amount is worked out here from products.json,
// so a customer cannot change the price from their browser.
const SHIPPING = 99; // rupees, flat, all India

const reply = (status, body) => Response.json(body, { status });

export default async (req) => {
  if (req.method !== 'POST') return reply(405, { error: 'Method not allowed' });
  const id = (process.env.RAZORPAY_KEY_ID || '').trim();
  const secret = (process.env.RAZORPAY_KEY_SECRET || '').trim();
  if (!id || !secret) return reply(500, { error: 'Payment keys are not set up yet.' });

  try {
    const { items, customer = {} } = await req.json();
    const c = {};
    for (const k of ['name', 'email', 'phone', 'address', 'city', 'pincode']) c[k] = String(customer[k] || '').trim().slice(0, 250);
    if (!c.name || !c.address || !c.city || !/^[6-9]\d{9}$/.test(c.phone) || !/^[1-9]\d{5}$/.test(c.pincode))
      return reply(400, { error: 'Please check your delivery details.' });
    if (!/^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/.test(c.email)) return reply(400, { error: 'Please enter a valid email address.' });
    if (!Array.isArray(items) || !items.length || items.length > 50) return reply(400, { error: 'Your basket is empty.' });

    const res = await fetch(new URL('/products.json', req.url), { cache: 'no-store' });
    if (!res.ok) throw new Error('products.json HTTP ' + res.status);
    const { products } = await res.json();

    let subtotal = 0;
    const lines = [];
    for (const item of items) {
      const p = products.find((x) => x.id === item.id);
      const qty = Number(item.qty);
      if (!p || p.soldOut || !(p.price > 0) || !Number.isInteger(qty) || qty < 1 || qty > 50)
        return reply(400, { error: 'An item in your basket is no longer available. Please refresh the page.' });
      subtotal += Math.round(p.price * 100) * qty;
      lines.push(`${qty} x ${String(p.name).replace(/\n/g, ' ')} (#${p.id}) @ Rs ${p.price}`);
    }

    // Razorpay allows 15 notes of up to 256 characters each.
    const notes = { ...c, shipping: 'Rs ' + SHIPPING };
    const text = lines.join('\n');
    if (text.length > 2000) return reply(400, { error: 'Too many different items for one order. Please split it into two.' });
    for (let i = 0; i < 8 && i * 250 < text.length; i++) notes['items_' + (i + 1)] = text.slice(i * 250, (i + 1) * 250);

    const r = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Basic ' + Buffer.from(`${id}:${secret}`).toString('base64'),
      },
      body: JSON.stringify({ amount: subtotal + SHIPPING * 100, currency: 'INR', receipt: 'bunaii_' + Date.now(), notes }),
    });
    const order = await r.json();
    if (!r.ok) throw new Error(order.error?.description || 'Razorpay HTTP ' + r.status);

    return reply(200, { key: id, orderId: order.id, amount: order.amount });
  } catch (err) {
    console.error('create-order failed:', err);
    return reply(500, { error: 'Could not start the payment (' + String(err.message).slice(0, 100) + '). Please try again.' });
  }
};
