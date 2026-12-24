import { pool } from '../db';
import { BASE, call, pay, sleep } from './lib';

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

async function main() {
  const { json: a } = await call('/api/eval/actors', {
    body: { riders: 3, restaurants: 1, customers: 1, near: { lat: 12.97, lng: 77.59 }, rider_capacity: 2 },
  });
  const rest = a.restaurants[0], cust = a.customers[0];
  const rp = (await pool.query('SELECT lat,lng FROM users WHERE id=$1', [rest.id])).rows[0];
  const dest = { lat: rp.lat + 0.02, lng: rp.lng + 0.01 };

  const order = (await call('/api/orders', {
    token: cust.token, headers: { 'idempotency-key': `demo-${Date.now()}` },
    body: { restaurant_id: rest.id, items: [{ name: 'Biryani', price: 150, qty: 2 }], delivery: dest },
  })).json;

  console.log(`\nWatch live in another terminal:\n  curl -N "${BASE}/api/orders/${order.id}/track?token=${cust.token}"\n`);
  console.log('starting in 10s...'); await sleep(10_000);

  await pay(order.id, 300); console.log('paid -> ACCEPTED'); await sleep(2000);
  await call(`/api/orders/${order.id}/status`, { token: rest.token, body: { status: 'READY' } }); console.log('READY');

  // find the rider that received the offer
  let rider: any = null, offerId = '';
  for (let i = 0; i < 30 && !rider; i++) {
    await sleep(1000);
    for (const r of a.riders) {
      const o = (await call(`/api/riders/${r.id}/offers`, { token: r.token })).json?.offers?.[0];
      if (o) { rider = r; offerId = o.offer_id; break; }
    }
  }
  if (!rider) throw new Error('no offer received');
  await call(`/api/riders/${rider.id}/offers/${offerId}/accept`, { method: 'POST', token: rider.token });
  console.log('rider accepted', rider.id);

  const start = (await pool.query('SELECT lat,lng FROM users WHERE id=$1', [rider.id])).rows[0];
  const ping = (lat: number, lng: number) => call(`/api/riders/${rider.id}/location`, { token: rider.token, body: { lat, lng } });

  for (let i = 1; i <= 6; i++) { await ping(lerp(start.lat, rp.lat, i / 6), lerp(start.lng, rp.lng, i / 6)); await sleep(1000); }
  await call(`/api/orders/${order.id}/status`, { token: rider.token, body: { status: 'PICKED_UP' } }); console.log('PICKED_UP');
  for (let i = 1; i <= 12; i++) { await ping(lerp(rp.lat, dest.lat, i / 12), lerp(rp.lng, dest.lng, i / 12)); await sleep(1000); }
  await call(`/api/orders/${order.id}/status`, { token: rider.token, body: { status: 'DELIVERED' } }); console.log('DELIVERED');

  const q = await call('/api/support/ask', { token: cust.token, body: { question: 'where is my order?', order_id: order.id } });
  console.log('support:', q.json);
  await pool.end();
}
main().catch(e => { console.error(e); process.exit(1); });