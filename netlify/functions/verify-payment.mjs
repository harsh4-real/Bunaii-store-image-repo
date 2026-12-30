// Confirms that a payment response really came from Razorpay.
import { createHmac, timingSafeEqual } from 'node:crypto';

export default async (req) => {
  if (req.method !== 'POST') return Response.json({ ok: false }, { status: 405 });
  try {
    const { razorpay_order_id: o, razorpay_payment_id: p, razorpay_signature: s } = await req.json();
    const expected = Buffer.from(createHmac('sha256', process.env.RAZORPAY_KEY_SECRET.trim()).update(`${o}|${p}`).digest('hex'));
    const given = Buffer.from(String(s));
    const ok = expected.length === given.length && timingSafeEqual(expected, given);
    return Response.json({ ok }, { status: ok ? 200 : 400 });
  } catch {
    return Response.json({ ok: false }, { status: 400 });
  }
};
