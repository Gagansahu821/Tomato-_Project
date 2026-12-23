import crypto from 'crypto';
import { pool } from '../db';

const BASE = process.env.BASE_URL ?? 'http://localhost:3000';
const SECRET = process.env.WEBHOOK_SECRET ?? 'whsec_aiopen_r2_test';

async function call(path: string, o: { method?: string; token?: string; body?: any; headers?: Record<string, string> } = {}) {
  const r = await fetch(BASE + path, {
    method: o.method ?? (o.body ? 'POST' : 'GET'),
    headers: { 'content-type': 'application/json', ...(o.token ? { authorization: `Bearer ${o.token}` } : {}), ...o.headers },
    body: o.body ? JSON.stringify(o.body) : undefined,
  });
  const text = await r.text();
  return { status: r.status, json: text ? JSON.parse(text) : null };
}

async function pay(orderId: string, amount: number) {
  const body = JSON.stringify({ id: `evt_${crypto.randomUUID()}`, type: 'payment.succeeded', data: { order_id: orderId, amount } });
  const t = Math.floor(Date.now() / 1000);
  const v1 = crypto.createHmac('sha256', SECRET).update(`${t}.${body}`).digest('hex');
  await fetch(BASE + '/api/payments/webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'x-signature': `t=${t},v1=${v1}` }, body });
}

async function main() {
  const RIDERS = 5, CAP = 2, N = 12;
  const { json: a } = await call('/api/eval/actors', {
    body: { riders: RIDERS, restaurants: 1, customers: 1, near: { lat: 12.97, lng: 77.59 }, rider_capacity: CAP },
  });
  const rest = a.restaurants[0], cust = a.customers[0];

  const orders = await Promise.all(Array.from({ length: N }, (_, i) =>
    call('/api/orders', {
      token: cust.token, headers: { 'idempotency-key': `chk-${Date.now()}-${i}` },
      body: { restaurant_id: rest.id, items: [{ name: 'x', price: 100, qty: 1 }], delivery: { lat: 12.98, lng: 77.6 } },
    }).then(r => r.json.id as string)));

  await Promise.all(orders.map(id => pay(id, 100)));
  await Promise.all(orders.map(id => call(`/api/orders/${id}/status`, { token: rest.token, body: { status: 'READY' } })));

  const accepted = new Set<string>();
  for (let tick = 0; tick < 20; tick++) {
    await new Promise(r => setTimeout(r, 1000));
    await Promise.all(a.riders.map(async (rd: any) => {
      const { json } = await call(`/api/riders/${rd.id}/offers`, { token: rd.token });
      await Promise.all((json?.offers ?? []).flatMap((o: any) =>
        [1, 2].map(() => call(`/api/riders/${rd.id}/offers/${o.offer_id}/accept`, { method: 'POST', token: rd.token })
          .then(r => { if (r.status === 200) accepted.add(o.order_id); }))));
    }));
  }

  const dupOrders = await pool.query(
    `SELECT order_id, count(*) FROM offers WHERE status IN ('PENDING','ACCEPTED') GROUP BY order_id HAVING count(*) > 1`);
  const overCap = await pool.query(
    `SELECT rider_id, count(*) FROM orders WHERE status IN ('READY','PICKED_UP') AND rider_id IS NOT NULL
     GROUP BY rider_id HAVING count(*) > $1`, [CAP]);
  const assigned = await pool.query(`SELECT count(*)::int AS n FROM orders WHERE id = ANY($1) AND rider_id IS NOT NULL`, [orders]);

  console.log({ orders: N, slots: RIDERS * CAP, acceptedOrders: accepted.size, assignedInDb: assigned.rows[0].n });
  console.log('orders with >1 active offer:', dupOrders.rowCount, '(want 0)');
  console.log('riders over capacity:', overCap.rowCount, '(want 0)');
  await pool.end();
}
main().catch(e => { console.error(e); process.exit(1); });