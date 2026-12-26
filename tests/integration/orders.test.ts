import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, boot, makeWorld, placeOrder, shutdown, webhook, World } from '../helpers';

let w: World;
beforeAll(async () => { await boot(false); w = await makeWorld(0, 2, 2); });
afterAll(() => shutdown());

const setStatus = (id: string, token: string, status: string) =>
  api('POST', `/api/orders/${id}/status`, { token, body: { status } });

describe('orders', () => {
  it('10 parallel requests with one Idempotency-Key create exactly one order', async () => {
    const key = 'idem-' + Math.random().toString(36).slice(2);
    const rs = await Promise.all(Array.from({ length: 10 }, () => placeOrder(w, { key })));
    expect(new Set(rs.map(r => r.json.id)).size).toBe(1);
    expect(rs.filter(r => r.status === 201)).toHaveLength(1);
    expect(rs.filter(r => r.status === 200)).toHaveLength(9);
  });

  it('same key with a different body is rejected', async () => {
    const key = 'idem2-' + Math.random().toString(36).slice(2);
    await placeOrder(w, { key });
    const r = await placeOrder(w, { key, price: 999 });
    expect(r.status).toBe(422);
    expect(r.json.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('missing Idempotency-Key and invalid bodies get the standard error shape', async () => {
    const r = await api('POST', '/api/orders', { token: w.customer.token, body: { restaurant_id: w.restaurant.id } });
    expect(r.status).toBe(400);
    expect(r.json.error).toMatchObject({ code: 'VALIDATION_ERROR' });
    expect((await api('GET', '/api/orders/not-a-uuid', { token: w.customer.token })).json.error.code).toBe('VALIDATION_ERROR');
    expect((await api('GET', `/api/orders/${crypto.randomUUID()}`)).json.error.code).toBe('UNAUTHORIZED');
  });

  it('roles are enforced', async () => {
    const r = await api('POST', '/api/orders', {
      token: w.restaurant.token, headers: { 'idempotency-key': 'role-test-123' },
      body: { restaurant_id: w.restaurant.id, items: [{ name: 'x', price: 1, qty: 1 }], delivery: { lat: 1, lng: 1 } },
    });
    expect(r.status).toBe(403);
  });

  it('state machine: unpaid accept, illegal jumps and wrong roles are rejected', async () => {
    const id = (await placeOrder(w)).json.id;
    const early = await setStatus(id, w.restaurant.token, 'ACCEPTED');
    expect(early.status).toBe(409);
    expect(early.json.error.code).toBe('PAYMENT_REQUIRED');

    const jump = await setStatus(id, w.restaurant.token, 'DELIVERED');
    expect(jump.status).toBe(409);
    expect(jump.json.error.code).toBe('ILLEGAL_TRANSITION');

    await webhook(id, 100); // -> ACCEPTED
    expect((await setStatus(id, w.restaurant.token, 'ACCEPTED')).json.error.code).toBe('ILLEGAL_TRANSITION');
    expect((await setStatus(id, w.customer.token, 'READY')).status).toBe(403);
    expect((await setStatus(id, w.restaurant.token, 'READY')).status).toBe(200);
    expect((await setStatus(id, w.customer.token, 'CANCELLED')).status).toBe(403); // customer cannot cancel once READY
  });

  it("customers cannot read each other's orders", async () => {
    const id = (await placeOrder(w)).json.id;
    expect((await api('GET', `/api/orders/${id}`, { token: w.customers[1].token })).status).toBe(403);
  });

  it('support answers from real data and never leaks other customers', async () => {
    const id = (await placeOrder(w)).json.id;
    const mine = await api('POST', '/api/support/ask', {
      token: w.customer.token, body: { question: 'where is my order?', order_id: id },
    });
    expect(mine.status).toBe(200);
    expect(mine.json.facts.status).toBe('PLACED');
    expect(mine.json.answer).toContain('PLACED');
    expect(mine.json.tools_used.length).toBeGreaterThan(0);

    const theirs = await api('POST', '/api/support/ask', {
      token: w.customers[1].token, body: { question: 'where is my order?', order_id: id },
    });
    expect(theirs.status).toBe(404);
  });
});