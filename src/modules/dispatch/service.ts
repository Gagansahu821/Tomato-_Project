import { PoolClient } from 'pg';
import { config } from '../../config';
import { query, tx } from '../../db';
import { AppError, errors } from '../../errors';
import { enqueueDispatch, enqueueExpiry } from '../../queue';
import { nearestOnline } from '../locations/store';

/**
 * LOCK ORDER (always): rider row -> order row -> offer row.
 * Every code path takes a subsequence of this order, so no deadlocks.
 */

/** Orders the rider is carrying + live offers that reserve a slot. */
async function riderLoad(c: PoolClient, riderId: string, excludeOfferId: string | null = null) {
  const r = await c.query(
    `SELECT
       (SELECT count(*) FROM orders WHERE rider_id=$1 AND status IN ('READY','PICKED_UP'))::int AS carrying,
       (SELECT count(*) FROM offers
         WHERE rider_id=$1 AND status='PENDING' AND expires_at > now()
           AND id IS DISTINCT FROM $2::uuid)::int AS pending`,
    [riderId, excludeOfferId],
  );
  return r.rows[0].carrying + r.rows[0].pending;
}

type OfferResult = { result: 'offered'; offerId: string } | { result: 'rider_full' | 'order_unavailable' };

async function tryOffer(orderId: string, riderId: string): Promise<OfferResult> {
  try {
    return await tx<OfferResult>(async c => {
      const rider = (await c.query(
        `SELECT capacity FROM users WHERE id=$1 AND role='rider' FOR UPDATE`, [riderId])).rows[0];
      if (!rider) return { result: 'rider_full' };

      const o = (await c.query(`SELECT status, rider_id FROM orders WHERE id=$1 FOR UPDATE`, [orderId])).rows[0];
      if (!o || o.status !== 'READY' || o.rider_id) return { result: 'order_unavailable' };

      if ((await riderLoad(c, riderId)) >= rider.capacity) return { result: 'rider_full' };

      const ins = await c.query(
        `INSERT INTO offers (order_id, rider_id, expires_at)
         VALUES ($1,$2, now() + make_interval(secs => $3)) RETURNING id`,
        [orderId, riderId, config.offerTtlSec]);
      await c.query(
        `INSERT INTO order_events (order_id, type, data) VALUES ($1,'OFFER_CREATED',$2)`,
        [orderId, JSON.stringify({ offer_id: ins.rows[0].id, rider_id: riderId })]);
      return { result: 'offered', offerId: ins.rows[0].id };
    });
  } catch (e: any) {
    if (e.code === '23505') return { result: 'order_unavailable' }; // unique index: someone else already offered it
    throw e;
  }
}

/** Offer a READY order to the nearest eligible online rider. Safe to run concurrently and repeatedly. */
export async function dispatchOrder(orderId: string) {
  // Free the unique-index slot if an old offer has lapsed but not been marked yet.
  await query(
    `UPDATE offers SET status='EXPIRED', responded_at=now()
     WHERE order_id=$1 AND status='PENDING' AND expires_at <= now()`, [orderId]);

  const [o] = await query(
    `SELECT o.status, o.rider_id, o.delivery_lat, o.delivery_lng, r.lat AS r_lat, r.lng AS r_lng
     FROM orders o JOIN users r ON r.id = o.restaurant_id WHERE o.id=$1`, [orderId]);
  if (!o || o.status !== 'READY' || o.rider_id) return 'skip';

  const active = await query(
    `SELECT 1 FROM offers WHERE order_id=$1 AND status IN ('PENDING','ACCEPTED')`, [orderId]);
  if (active.length) return 'already_offered';

  // Riders who recently ignored/declined this order are skipped so it moves to the NEXT rider.
  const recent = new Set((await query(
    `SELECT rider_id FROM offers WHERE order_id=$1 AND created_at > now() - make_interval(secs => $2)`,
    [orderId, config.offerRetryCooldownSec])).map((r: any) => r.rider_id));

  const pickLat = o.r_lat ?? o.delivery_lat;
  const pickLng = o.r_lng ?? o.delivery_lng;
  const candidates = await nearestOnline(pickLat, pickLng, config.dispatchRadiusM, 30);

  for (const cand of candidates) {
    if (recent.has(cand.riderId)) continue;
    const res = await tryOffer(orderId, cand.riderId);
    if (res.result === 'offered') {
      await enqueueExpiry(res.offerId, config.offerTtlSec);
      return 'offered';
    }
    if (res.result === 'order_unavailable') return 'skip';
    // rider_full -> try next nearest
  }
  return 'no_rider'; // sweeper retries every few seconds
}

/** Timer path. Conditional UPDATE: if accept won the race, this matches 0 rows. */
export async function expireOffer(offerId: string) {
  const rows = await query(
    `WITH ex AS (
       UPDATE offers SET status='EXPIRED', responded_at=now()
       WHERE id=$1 AND status='PENDING' AND expires_at <= now()
       RETURNING id, order_id, rider_id)
     INSERT INTO order_events (order_id, type, data)
     SELECT order_id, 'OFFER_EXPIRED', jsonb_build_object('offer_id', id, 'rider_id', rider_id) FROM ex
     RETURNING order_id`, [offerId]);
  if (rows.length) await enqueueDispatch(rows[0].order_id);
}

export async function acceptOffer(riderId: string, offerId: string) {
  const [pre] = await query(`SELECT order_id FROM offers WHERE id=$1 AND rider_id=$2`, [offerId, riderId]);
  if (!pre) throw errors.notFound('Offer');

  return tx(async c => {
    // rider -> order -> offer
    const rider = (await c.query(`SELECT capacity FROM users WHERE id=$1 FOR UPDATE`, [riderId])).rows[0];
    const order = (await c.query(`SELECT status, rider_id FROM orders WHERE id=$1 FOR UPDATE`, [pre.order_id])).rows[0];
    const offer = (await c.query(
      `SELECT status, (expires_at <= now()) AS expired FROM offers WHERE id=$1 FOR UPDATE`, [offerId])).rows[0];

    if (offer.status === 'ACCEPTED') return { offer_id: offerId, order_id: pre.order_id, status: 'ACCEPTED' }; // idempotent retry
    if (offer.status === 'EXPIRED' || (offer.status === 'PENDING' && offer.expired)) {
      throw new AppError(410, 'OFFER_EXPIRED', 'Offer expired; the order has been or will be offered to another rider');
    }
    if (offer.status !== 'PENDING') throw errors.conflict('OFFER_NOT_AVAILABLE', `Offer is ${offer.status}`);

    if (order.status !== 'READY' || order.rider_id) {
      throw errors.conflict('ORDER_UNAVAILABLE', 'Order is no longer available');
    }
    // Defence in depth: offer-time reservation should make this impossible to trip.
    if ((await riderLoad(c, riderId, offerId)) >= rider.capacity) {
      throw errors.conflict('CAPACITY_EXCEEDED', 'Rider is at capacity');
    }

    await c.query(`UPDATE offers SET status='ACCEPTED', responded_at=now() WHERE id=$1`, [offerId]);
    await c.query(`UPDATE orders SET rider_id=$2, updated_at=now() WHERE id=$1`, [pre.order_id, riderId]);
    await c.query(
      `INSERT INTO order_events (order_id, type, actor_id, data) VALUES ($1,'RIDER_ASSIGNED',$2,$3)`,
      [pre.order_id, riderId, JSON.stringify({ offer_id: offerId })]);
    return { offer_id: offerId, order_id: pre.order_id, status: 'ACCEPTED' };
  });
}

export async function declineOffer(riderId: string, offerId: string) {
  const rows = await query(
    `WITH d AS (
       UPDATE offers SET status='DECLINED', responded_at=now()
       WHERE id=$1 AND rider_id=$2 AND status='PENDING' RETURNING order_id, id)
     INSERT INTO order_events (order_id, type, actor_id, data)
     SELECT order_id, 'OFFER_DECLINED', $2::uuid, jsonb_build_object('offer_id', id) FROM d
     RETURNING order_id`, [offerId, riderId]);
  if (!rows.length) throw errors.conflict('OFFER_NOT_AVAILABLE', 'Offer is not pending');
  await enqueueDispatch(rows[0].order_id);
  return { offer_id: offerId, status: 'DECLINED' };
}

/** Safety net: lost jobs, no riders available earlier, crashes between commit and enqueue. */
export async function sweep() {
  await query(
    `WITH ex AS (
       UPDATE offers SET status='EXPIRED', responded_at=now()
       WHERE status='PENDING' AND expires_at <= now() RETURNING id, order_id, rider_id)
     INSERT INTO order_events (order_id, type, data)
     SELECT order_id, 'OFFER_EXPIRED', jsonb_build_object('offer_id', id, 'rider_id', rider_id) FROM ex`);

  const stuck = await query(
    `SELECT o.id FROM orders o
     WHERE o.status='READY' AND o.rider_id IS NULL
       AND NOT EXISTS (SELECT 1 FROM offers f WHERE f.order_id=o.id AND f.status IN ('PENDING','ACCEPTED'))
     ORDER BY o.updated_at LIMIT 300`);
  await Promise.all(stuck.map((s: any) => enqueueDispatch(s.id)));
}