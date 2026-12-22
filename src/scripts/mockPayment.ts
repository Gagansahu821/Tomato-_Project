import crypto from 'crypto';

const [orderId, amount, eventId] = process.argv.slice(2);
if (!orderId || !amount) {
  console.error('usage: tsx src/scripts/mockPayment.ts <orderId> <amount> [eventId]');
  process.exit(1);
}
const secret = process.env.WEBHOOK_SECRET ?? 'whsec_aiopen_r2_test';
const base = process.env.BASE_URL ?? 'http://localhost:3000';

const body = JSON.stringify({
  id: eventId ?? `evt_${crypto.randomUUID()}`,
  type: 'payment.succeeded',
  data: { order_id: orderId, amount: Number(amount) },
});
const t = Math.floor(Date.now() / 1000);
const v1 = crypto.createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');

fetch(`${base}/api/payments/webhook`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-signature': `t=${t},v1=${v1}` },
  body,
}).then(async r => console.log(r.status, await r.text()));