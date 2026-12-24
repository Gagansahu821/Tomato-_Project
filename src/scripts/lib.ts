import crypto from 'crypto';

export const BASE = process.env.BASE_URL ?? 'http://localhost:3000';
export const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

export async function call(path: string, o: { method?: string; token?: string; body?: any; headers?: Record<string, string> } = {}) {
  const r = await fetch(BASE + path, {
    method: o.method ?? (o.body ? 'POST' : 'GET'),
    headers: { 'content-type': 'application/json', ...(o.token ? { authorization: `Bearer ${o.token}` } : {}), ...o.headers },
    body: o.body ? JSON.stringify(o.body) : undefined,
  });
  const text = await r.text();
  return { status: r.status, json: text ? JSON.parse(text) : null };
}

export async function pay(orderId: string, amount: number) {
  const secret = process.env.WEBHOOK_SECRET ?? 'whsec_aiopen_r2_test';
  const body = JSON.stringify({ id: `evt_${crypto.randomUUID()}`, type: 'payment.succeeded', data: { order_id: orderId, amount } });
  const t = Math.floor(Date.now() / 1000);
  const v1 = crypto.createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
  await fetch(BASE + '/api/payments/webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'x-signature': `t=${t},v1=${v1}` }, body });
}