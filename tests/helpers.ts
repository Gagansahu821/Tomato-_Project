import crypto from 'crypto';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app';
import { pool, query } from '../src/db';
import { redis } from '../src/redis';
import { dispatchQueue } from '../src/queue';
import { startWorker } from '../src/modules/dispatch/worker';

export const SECRET = 'whsec_aiopen_r2_test';
export const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

let app: FastifyInstance;
let stopWorker: (() => Promise<void>) | null = null;

export async function boot(withWorker = true) {
  app = await buildApp();
  await app.ready();
  if (withWorker) stopWorker = await startWorker(app.log);
}

export async function shutdown() {
  await stopWorker?.();
  await app.close();
  await dispatchQueue.close();
  await pool.end();
  redis.disconnect();
}

export async function api(
  method: string, url: string,
  o: { token?: string; body?: unknown; raw?: string; headers?: Record<string, string> } = {},
) {
  const res = await app.inject({
    method: method as any, url,
    headers: {
      ...(o.token ? { authorization: `Bearer ${o.token}` } : {}),
      ...(o.body !== undefined || o.raw !== undefined ? { 'content-type': 'application/json' } : {}),
      ...o.headers,
    },
    payload: o.raw ?? (o.body !== undefined ? JSON.stringify(o.body) : undefined),
  });
  return { status: res.statusCode, json: res.body ? JSON.parse(res.body) : null };
}

export function sign(body: string, t = Math.floor(Date.now() / 1000), secret = SECRET) {
  return `t=${t},v1=${crypto.createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;
}

export function webhook(orderId: string, amount: number, o: { id?: string; t?: number; secret?: string } = {}) {
  const raw = JSON.stringify({
    id: o.id ?? `evt_${crypto.randomUUID()}`, type: 'payment.succeeded', data: { order_id: orderId, amount },
  });
  return api('POST', '/api/payments/webhook', { raw, headers: { 'x-signature': sign(raw, o.t, o.secret) } });
}

export async function makeWorld(riders: number, cap = 2, customers = 1) {
  const near = { lat: 20 + Math.random() * 40, lng: -120 + Math.random() * 60 };
  const r = await api('POST', '/api/eval/actors', {
    body: { riders, restaurants: 1, customers, near, rider_capacity: cap },
  });
  const j = r.json;
  return { riders: j.riders as any[], restaurant: j.restaurants[0], customer: j.customers[0], customers: j.customers as any[], near };
}
export type World = Awaited<ReturnType<typeof makeWorld>>;

export function placeOrder(w: World, o: { key?: string; price?: number; customer?: any } = {}) {
  return api('POST', '/api/orders', {
    token: (o.customer ?? w.customer).token,
    headers: { 'idempotency-key': o.key ?? crypto.randomUUID() },
    body: {
      restaurant_id: w.restaurant.id,
      items: [{ name: 'x', price: o.price ?? 100, qty: 1 }],
      delivery: { lat: w.near.lat + 0.01, lng: w.near.lng + 0.01 },
    },
  });
}

export async function readyOrder(w: World) {
  const id = (await placeOrder(w)).json.id as string;
  await webhook(id, 100);
  await api('POST', `/api/orders/${id}/status`, { token: w.restaurant.token, body: { status: 'READY' } });
  return id;
}

export async function waitFor<T>(fn: () => Promise<T | null | undefined | false>, ms = 10_000, every = 200) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('waitFor timed out');
    await sleep(every);
  }
}

export async function offerFor(w: World, orderId: string) {
  for (const r of w.riders) {
    const { json } = await api('GET', `/api/riders/${r.id}/offers`, { token: r.token });
    const hit = json.offers.find((o: any) => o.order_id === orderId);
    if (hit) return { rider: r, offerId: hit.offer_id as string };
  }
  return null;
}

/** The safety properties. Every race test ends by asserting these are all empty. */
export async function invariants(orderIds: string[], cap: number) {
  const duplicateActive = await query(
    `SELECT order_id FROM offers WHERE order_id = ANY($1) AND status IN ('PENDING','ACCEPTED')
     GROUP BY order_id HAVING count(*) > 1`, [orderIds]);
  const overCapacity = await query(
    `SELECT rider_id FROM orders WHERE id = ANY($1) AND rider_id IS NOT NULL AND status IN ('READY','PICKED_UP')
     GROUP BY rider_id HAVING count(*) > $2`, [orderIds, cap]);
  const orphanAssignments = await query(
    `SELECT o.id FROM orders o WHERE o.id = ANY($1) AND o.rider_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM offers f WHERE f.order_id = o.id AND f.rider_id = o.rider_id AND f.status = 'ACCEPTED')`, [orderIds]);
  return { duplicateActive, overCapacity, orphanAssignments };
}
export const CLEAN = { duplicateActive: [], overCapacity: [], orphanAssignments: [] };
export { query };