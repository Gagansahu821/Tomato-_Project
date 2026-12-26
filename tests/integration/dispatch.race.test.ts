import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dispatchOrder } from '../../src/modules/dispatch/service';
import {
  api, boot, CLEAN, invariants, makeWorld, offerFor, placeOrder, query, readyOrder, shutdown, sleep, waitFor,
} from '../helpers';

beforeAll(() => boot());
afterAll(() => shutdown());

const countAssigned = async (ids: string[]) =>
  (await query(`SELECT count(*)::int AS n FROM orders WHERE id = ANY($1) AND rider_id IS NOT NULL`, [ids]))[0].n as number;

describe('dispatch under concurrency', () => {
  it('25 parallel dispatches of one order create exactly one live offer', async () => {
    const w = await makeWorld(8, 2);
    const id = await readyOrder(w);
    await Promise.all(Array.from({ length: 25 }, () => dispatchOrder(id)));
    const [{ n }] = await query(
      `SELECT count(*)::int AS n FROM offers WHERE order_id=$1 AND status IN ('PENDING','ACCEPTED')`, [id]);
    expect(n).toBe(1);
  });

  it('storm: 20 orders, 6 riders x capacity 2, every offer accepted 3x in parallel -> exactly 12 assigned, no violations', async () => {
    const w = await makeWorld(6, 2);
    const ids = await Promise.all(Array.from({ length: 20 }, () => readyOrder(w)));

    await waitFor(async () => {
      await Promise.all(w.riders.map(async r => {
        const { json } = await api('GET', `/api/riders/${r.id}/offers`, { token: r.token });
        await Promise.all(json.offers.flatMap((o: any) => [0, 1, 2].map(() =>
          api('POST', `/api/riders/${r.id}/offers/${o.offer_id}/accept`, { token: r.token }))));
      }));
      return (await countAssigned(ids)) === 12;
    }, 30_000, 300);

    expect(await invariants(ids, 2)).toEqual(CLEAN);
    await sleep(4000); // sweeper keeps retrying the 8 leftovers; nothing may change
    expect(await countAssigned(ids)).toBe(12);
    expect(await invariants(ids, 2)).toEqual(CLEAN);
  });

  it('accepting after the timeout is rejected (410) and the order moves to the next rider', async () => {
    const w = await makeWorld(2, 2);
    const id = await readyOrder(w);

    const first = await waitFor(() => offerFor(w, id), 8000);
    await sleep(3600); // TTL is 3s in tests

    const late = await api('POST', `/api/riders/${first.rider.id}/offers/${first.offerId}/accept`, { token: first.rider.token });
    expect(late.status).toBe(410);
    expect(late.json.error.code).toBe('OFFER_EXPIRED');

    const second = await waitFor(async () => {
      const o = await offerFor(w, id);
      return o && o.rider.id !== first.rider.id ? o : null;
    }, 10_000);
    const ok = await api('POST', `/api/riders/${second.rider.id}/offers/${second.offerId}/accept`, { token: second.rider.token });
    expect(ok.status).toBe(200);
    expect(await invariants([id], 2)).toEqual(CLEAN);
  });

  it('a rider is never offered or assigned beyond capacity', async () => {
    const w = await makeWorld(1, 2);
    const ids = await Promise.all(Array.from({ length: 5 }, () => readyOrder(w)));
    const r = w.riders[0];

    let maxLive = 0;
    for (let i = 0; i < 20; i++) {
      const { json } = await api('GET', `/api/riders/${r.id}/offers`, { token: r.token });
      maxLive = Math.max(maxLive, json.offers.length);
      await sleep(300);
    }
    expect(maxLive).toBeGreaterThan(0);
    expect(maxLive).toBeLessThanOrEqual(2); // pending offers reserve capacity

    await waitFor(async () => {
      const { json } = await api('GET', `/api/riders/${r.id}/offers`, { token: r.token });
      for (const o of json.offers) await api('POST', `/api/riders/${r.id}/offers/${o.offer_id}/accept`, { token: r.token });
      return (await countAssigned(ids)) === 2;
    }, 15_000, 300);

    await sleep(5000);
    expect((await api('GET', `/api/riders/${r.id}/offers`, { token: r.token })).json.offers).toHaveLength(0);
    expect(await countAssigned(ids)).toBe(2);
    expect(await invariants(ids, 2)).toEqual(CLEAN);
  });

  it('accepting an offer for a cancelled order fails and assigns nobody', async () => {
    const w = await makeWorld(1, 2);
    const id = await readyOrder(w);
    const hit = await waitFor(() => offerFor(w, id), 8000);

    const c = await api('POST', `/api/orders/${id}/status`, { token: w.restaurant.token, body: { status: 'CANCELLED' } });
    expect(c.status).toBe(200);

    const r = await api('POST', `/api/riders/${hit.rider.id}/offers/${hit.offerId}/accept`, { token: hit.rider.token });
    expect(r.status).toBe(409);
    expect(r.json.error.code).toBe('OFFER_NOT_AVAILABLE');
    const [o] = await query(`SELECT rider_id FROM orders WHERE id=$1`, [id]);
    expect(o.rider_id).toBeNull();
  });
});