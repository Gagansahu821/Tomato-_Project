import crypto from 'crypto';
import { pool } from '../db';
import { call, pay, sleep } from './lib';

const N_RIDERS = Number(process.env.SIM_RIDERS ?? 100);
const N_ORDERS = Number(process.env.SIM_ORDERS ?? 300);
const DURATION_S = Number(process.env.SIM_DURATION_S ?? 120);
const N_REST = Number(process.env.SIM_RESTAURANTS ?? 25);
const N_CUST = Number(process.env.SIM_CUSTOMERS ?? 60);
const SPEED = Number(process.env.SIM_SPEED_MPS ?? 100); // compressed so deliveries finish inside a 2-minute run
const CAP = 2;
const NEAR = { lat: 12.9716, lng: 77.5946 };
const runId = crypto.randomUUID().slice(0, 8);

type Pt = { lat: number; lng: number };
const stats = { created: 0, createFailed: 0, accept200: 0, accept410: 0, accept409: 0, delivered: 0, http5xx: 0, http429: 0 };
const readyAt = new Map<string, number>();
const assignedAt = new Map<string, number>();
const winner = new Map<string, string>();
const orders = new Map<string, { rest: Pt; dest: Pt }>();
let doubleAssign = 0, capacityViol = 0;

const api = async (...a: Parameters<typeof call>) => {
  const r = await call(...a);
  if (r.status >= 500) stats.http5xx++;
  if (r.status === 429) stats.http429++;
  return r;
};

const M_PER_DEG = 111_000;
const dist = (a: Pt, b: Pt) => Math.hypot((a.lat - b.lat) * M_PER_DEG, (a.lng - b.lng) * M_PER_DEG * Math.cos((a.lat * Math.PI) / 180));
function stepToward(p: Pt, t: Pt, m: number): Pt {
  const d = dist(p, t);
  if (d <= m) return { ...t };
  const f = m / d;
  return { lat: p.lat + (t.lat - p.lat) * f, lng: p.lng + (t.lng - p.lng) * f };
}
const jitter = (c: Pt, d: number): Pt => ({ lat: c.lat + (Math.random() - 0.5) * d, lng: c.lng + (Math.random() - 0.5) * d });
const pct = (xs: number[], p: number) => (xs.length ? xs.slice().sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))] : 0);

interface Task { orderId: string; phase: 'toRest' | 'toCust' }

async function riderAgent(r: { id: string; token: string }, start: Pt, stopAt: number) {
  let pos = start, tick = 0, last = Date.now();
  const tasks: Task[] = [];
  while (Date.now() < stopAt) {
    const t0 = Date.now();
    const dt = (t0 - last) / 1000; last = t0; tick++;

    const offers = (await api(`/api/riders/${r.id}/offers`, { token: r.token })).json?.offers ?? [];
    for (const o of offers) {
      const res = await api(`/api/riders/${r.id}/offers/${o.offer_id}/accept`, { method: 'POST', token: r.token });
      if (res.status === 200) {
        stats.accept200++;
        const prev = winner.get(o.order_id);
        if (prev && prev !== r.id) doubleAssign++;
        winner.set(o.order_id, r.id);
        if (!assignedAt.has(o.order_id)) assignedAt.set(o.order_id, Date.now());
        if (!tasks.some(t => t.orderId === o.order_id)) tasks.push({ orderId: o.order_id, phase: 'toRest' });
        if (tasks.length > CAP) capacityViol++;
      } else if (res.status === 410) stats.accept410++;
      else if (res.status === 409) stats.accept409++;
    }

    const cur = tasks[0];
    if (cur) {
      const info = orders.get(cur.orderId)!;
      const target = cur.phase === 'toRest' ? info.rest : info.dest;
      pos = stepToward(pos, target, SPEED * dt);
      if (dist(pos, target) < 30) {
        if (cur.phase === 'toRest') {
          const s = await api(`/api/orders/${cur.orderId}/status`, { token: r.token, body: { status: 'PICKED_UP' } });
          if (s.status === 200) cur.phase = 'toCust'; else tasks.shift();
        } else {
          const s = await api(`/api/orders/${cur.orderId}/status`, { token: r.token, body: { status: 'DELIVERED' } });
          if (s.status === 200) stats.delivered++;
          tasks.shift();
        }
      }
    } else {
      pos = jitter(pos, 0.0004);
    }

    if (tick % 5 === 1) await api(`/api/riders/${r.id}/location`, { token: r.token, body: pos }); // every 5s, per the brief
    await sleep(Math.max(0, 1000 - (Date.now() - t0)));
  }
}

async function orderFlow(i: number, cust: any, rest: any, restPos: Pt, delayMs: number) {
  await sleep(delayMs);
  const dest = jitter(NEAR, 0.04);
  const r = await api('/api/orders', {
    token: cust.token, headers: { 'idempotency-key': `sim-${runId}-${i}` },
    body: { restaurant_id: rest.id, items: [{ name: 'Meal', price: 120, qty: 1 }], delivery: dest },
  });
  if (r.status !== 201) { stats.createFailed++; return; }
  stats.created++;
  const id = r.json.id as string;
  orders.set(id, { rest: restPos, dest });
  await pay(id, 120);
  await sleep(2000 + Math.random() * 6000); // preparation time
  const s = await api(`/api/orders/${id}/status`, { token: rest.token, body: { status: 'READY' } });
  if (s.status === 200) readyAt.set(id, Date.now());
}

async function main() {
  console.log(`simulating ${N_ORDERS} orders, ${N_RIDERS} riders (capacity ${CAP}) over ${DURATION_S}s`);
  const a = (await call('/api/eval/actors', {
    body: { riders: N_RIDERS, restaurants: N_REST, customers: N_CUST, near: NEAR, rider_capacity: CAP },
  })).json;

  const pos = new Map<string, Pt>();
  for (const u of (await pool.query(
    `SELECT id, lat, lng FROM users WHERE id = ANY($1)`,
    [[...a.riders, ...a.restaurants].map((x: any) => x.id)])).rows) pos.set(u.id, { lat: u.lat, lng: u.lng });

  const GRACE_S = 40;
  const stopAt = Date.now() + (DURATION_S + GRACE_S) * 1000;
  const riders = a.riders.map((r: any) => riderAgent(r, pos.get(r.id)!, stopAt));

  const spread = DURATION_S * 0.85 * 1000;
  const flows = Array.from({ length: N_ORDERS }, (_, i) => {
    const rest = a.restaurants[i % N_REST], cust = a.customers[i % N_CUST];
    return orderFlow(i, cust, rest, pos.get(rest.id)!, (i / N_ORDERS) * spread);
  });
  await Promise.all(flows);
  await Promise.all(riders);

  const ids = [...orders.keys()];
  const dup = (await pool.query(
    `SELECT order_id FROM offers WHERE order_id = ANY($1) AND status IN ('PENDING','ACCEPTED') GROUP BY 1 HAVING count(*) > 1`, [ids])).rowCount;
  const over = (await pool.query(
    `SELECT rider_id FROM orders WHERE id = ANY($1) AND rider_id IS NOT NULL AND status IN ('READY','PICKED_UP')
     GROUP BY 1 HAVING count(*) > $2`, [ids, CAP])).rowCount;

  const lat = [...assignedAt].filter(([id]) => readyAt.has(id)).map(([id, t]) => (t - readyAt.get(id)!) / 1000);
  console.table({
    orders_created: stats.created, ready: readyAt.size, assigned: assignedAt.size, delivered: stats.delivered,
    create_failed: stats.createFailed, http_5xx: stats.http5xx, http_429: stats.http429,
    accept_200: stats.accept200, accept_410_expired: stats.accept410, accept_409_lost_race: stats.accept409,
    'READY->assigned p50 (s)': +pct(lat, 0.5).toFixed(1), 'p95 (s)': +pct(lat, 0.95).toFixed(1), 'max (s)': +Math.max(0, ...lat).toFixed(1),
  });
  console.log('double assignment (client-observed):', doubleAssign, '(want 0)');
  console.log('riders over capacity (client-observed):', capacityViol, '(want 0)');
  console.log('orders with >1 live offer (DB):', dup, '(want 0)');
  console.log('riders over capacity (DB):', over, '(want 0)');
  await pool.end();
  process.exit(doubleAssign || capacityViol || dup || over || stats.http5xx ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });