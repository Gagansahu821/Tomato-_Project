import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, boot, makeWorld, placeOrder, shutdown, sign, webhook, World } from '../helpers';

let w: World;
beforeAll(async () => { await boot(false); w = await makeWorld(0, 2); });
afterAll(() => shutdown());

const get = async (id: string) =>
  (await api('GET', `/api/orders/${id}`, { token: w.customer.token })).json;
const fresh = async () => (await placeOrder(w)).json.id as string;

describe('payment webhook', () => {
  it('valid event marks paid and accepts the order', async () => {
    const id = await fresh();
    const r = await webhook(id, 100);
    expect(r.status).toBe(200);
    expect(r.json.result).toBe('accepted');
    const o = await get(id);
    expect(o.status).toBe('ACCEPTED');
    expect(o.payment_status).toBe('PAID');
  });

  it('replayed event id is acknowledged with no side effects', async () => {
    const id = await fresh();
    await webhook(id, 100, { id: 'evt_replay_1' + id });
    const again = await webhook(id, 100, { id: 'evt_replay_1' + id });
    expect(again.status).toBe(200);
    expect(again.json.result).toBe('duplicate');
  });

  it('8 parallel deliveries of the same event process exactly once', async () => {
    const id = await fresh();
    const rs = await Promise.all(Array.from({ length: 8 }, () => webhook(id, 100, { id: 'evt_par_' + id })));
    expect(rs.filter(r => r.json.result === 'accepted')).toHaveLength(1);
    expect(rs.filter(r => r.json.result === 'duplicate')).toHaveLength(7);
  });

  it('forged signature (wrong secret) is rejected and the order is untouched', async () => {
    const id = await fresh();
    const r = await webhook(id, 100, { secret: 'whsec_wrong' });
    expect(r.status).toBe(401);
    expect(r.json.error.code).toBe('INVALID_SIGNATURE');
    expect((await get(id)).status).toBe('PLACED');
  });

  it('tampered body is rejected', async () => {
    const id = await fresh();
    const signed = JSON.stringify({ id: 'evt_t1', type: 'payment.succeeded', data: { order_id: id, amount: 1 } });
    const sent = JSON.stringify({ id: 'evt_t1', type: 'payment.succeeded', data: { order_id: id, amount: 100 } });
    const r = await api('POST', '/api/payments/webhook', { raw: sent, headers: { 'x-signature': sign(signed) } });
    expect(r.status).toBe(401);
  });

  it('old but correctly signed event is rejected (replay window)', async () => {
    const id = await fresh();
    const r = await webhook(id, 100, { t: Math.floor(Date.now() / 1000) - 3600 });
    expect(r.status).toBe(401);
    expect(r.json.error.code).toBe('STALE_SIGNATURE');
  });

  it('missing header is rejected; wrong amount is rejected without paying', async () => {
    const id = await fresh();
    const none = await api('POST', '/api/payments/webhook', { raw: '{"id":"x","type":"payment.succeeded"}' });
    expect(none.status).toBe(401);
    const bad = await webhook(id, 5);
    expect(bad.status).toBe(422);
    expect((await get(id)).payment_status).toBe('PENDING');
  });
});