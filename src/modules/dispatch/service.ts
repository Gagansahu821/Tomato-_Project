import { PoolClient } from 'pg';
import { config } from '../../config';
import { query, tx } from '../../db';
import { AppError, errors } from '../../errors';
import { enqueueDispatch, enqueueExpiry } from '../../queue';
import { nearestOnline } from '../locations/store';
import { publishOrderEvent } from '../../events';
import { haversineM } from '../tracking/eta';


/**
 * Batching: among nearby candidates, prefer a rider who is still waiting at the restaurant area with
 * a READY order whose pickup AND drop-off are close to this one. Capacity is still enforced in tryOffer.
 */
async function preferBatchable(
  cands: { riderId: string; distanceM: number }[],
  o: { pickup: { lat: number; lng: number }; drop: { lat: number; lng: number } },
) {
  if (!config.batchingEnabled || cands.length < 2) return cands;
  const open = await query(
    `SELECT o.rider_id, r.lat AS r_lat, r.lng AS r_lng, o.delivery_lat, o.delivery_lng
     FROM orders o JOIN users r ON r.id = o.restaurant_id
     WHERE o.rider_id = ANY($1) AND o.status = 'READY' AND r.lat IS NOT NULL`,
    [cands.map(c => c.riderId)]);
  const good = new Set<string>();
  for (const x of open) {
    const pickupClose = haversineM({ lat: x.r_lat, lng: x.r_lng }, o.pickup) <= config.batchRestaurantM;
    const dropClose = haversineM({ lat: x.delivery_lat, lng: x.delivery_lng }, o.drop) <= config.batchDropM;
    if (pickupClose && dropClose) good.add(x.rider_id);
  }
  return [...cands.filter(c => good.has(c.riderId)), ...cands.filter(c => !good.has(c.riderId))];
}
async function riderLoad(
  c: PoolClient,
  riderId: string,
  excludeOfferId: string | null = null
) {
  const r = await c.query(
    `SELECT
       (SELECT count(*) FROM orders
        WHERE rider_id=$1 AND status IN ('READY','PICKED_UP'))::int AS carrying,

       (SELECT count(*) FROM offers
        WHERE rider_id=$1
          AND status='PENDING'
          AND expires_at > now()
          AND id IS DISTINCT FROM $2::uuid)::int AS pending`,
    [riderId, excludeOfferId]
  );

  return r.rows[0].carrying + r.rows[0].pending;
}

type OfferResult =
  | { result: 'offered'; offerId: string }
  | { result: 'rider_full' | 'order_unavailable' };


/**
 * Attempt to create an offer for a rider.
 */
async function tryOffer(
  orderId: string,
  riderId: string
): Promise<OfferResult> {
  try {
    return await tx<OfferResult>(async c => {

      const rider = (
        await c.query(
          `SELECT capacity
           FROM users
           WHERE id=$1 AND role='rider'
           FOR UPDATE`,
          [riderId]
        )
      ).rows[0];

      if (!rider) {
        return { result: 'rider_full' };
      }

      const order = (
        await c.query(
          `SELECT status, rider_id
           FROM orders
           WHERE id=$1
           FOR UPDATE`,
          [orderId]
        )
      ).rows[0];

      if (!order || order.status !== 'READY' || order.rider_id) {
        return { result: 'order_unavailable' };
      }

      if ((await riderLoad(c, riderId)) >= rider.capacity) {
        return { result: 'rider_full' };
      }

      const ins = await c.query(
        `INSERT INTO offers (order_id, rider_id, expires_at)
         VALUES ($1,$2,now() + make_interval(secs => $3))
         RETURNING id`,
        [orderId, riderId, config.offerTtlSec]
      );

      const offerId = ins.rows[0].id;

      await c.query(
        `INSERT INTO order_events (order_id, type, data)
         VALUES ($1,'OFFER_CREATED',$2)`,
        [
          orderId,
          JSON.stringify({
            offer_id: offerId,
            rider_id: riderId
          })
        ]
      );

      return {
        result: 'offered',
        offerId
      };
    });

  } catch (e: any) {
    if (e.code === '23505') {
      return { result: 'order_unavailable' };
    }

    throw e;
  }
}


/**
 * Find and offer a READY order to the nearest eligible rider.
 */
export async function dispatchOrder(orderId: string) {

  // Expire old pending offers.
  await query(
    `UPDATE offers
     SET status='EXPIRED', responded_at=now()
     WHERE order_id=$1
       AND status='PENDING'
       AND expires_at <= now()`,
    [orderId]
  );

  const [order] = await query(
    `SELECT
       o.status,
       o.rider_id,
       o.delivery_lat,
       o.delivery_lng,
       r.lat AS r_lat,
       r.lng AS r_lng
     FROM orders o
     JOIN users r ON r.id=o.restaurant_id
     WHERE o.id=$1`,
    [orderId]
  );

  if (!order || order.status !== 'READY' || order.rider_id) {
    return 'skip';
  }

  const active = await query(
    `SELECT 1
     FROM offers
     WHERE order_id=$1
       AND status IN ('PENDING','ACCEPTED')`,
    [orderId]
  );

  if (active.length) {
    return 'already_offered';
  }

  // Skip riders recently offered this order.
  const recent = new Set(
    (
      await query(
        `SELECT rider_id
         FROM offers
         WHERE order_id=$1
           AND created_at > now() - make_interval(secs => $2)`,
        [orderId, config.offerRetryCooldownSec]
      )
    ).map((r: any) => r.rider_id)
  );

  const pickLat = order.r_lat ?? order.delivery_lat;
  const pickLng = order.r_lng ?? order.delivery_lng;

  const candidates = await nearestOnline(
    pickLat,
    pickLng,
    config.dispatchRadiusM,
    30
  );

  for (const candidate of candidates) {

    if (recent.has(candidate.riderId)) {
      continue;
    }

    const result = await tryOffer(
      orderId,
      candidate.riderId
    );

    if (result.result === 'offered') {

      await enqueueExpiry(
        result.offerId,
        config.offerTtlSec
      );

      return 'offered';
    }

    if (result.result === 'order_unavailable') {
      return 'skip';
    }

    // If rider is full, try the next nearest rider.
  }

  return 'no_rider';
}


/**
 * Expire an offer after its timeout.
 */
export async function expireOffer(offerId: string) {

  const rows = await query(
    `WITH ex AS (
       UPDATE offers
       SET status='EXPIRED', responded_at=now()
       WHERE id=$1
         AND status='PENDING'
         AND expires_at <= now()
       RETURNING id, order_id, rider_id
     )
     INSERT INTO order_events (order_id, type, data)
     SELECT
       order_id,
       'OFFER_EXPIRED',
       jsonb_build_object(
         'offer_id', id,
         'rider_id', rider_id
       )
     FROM ex
     RETURNING order_id`,
    [offerId]
  );

  if (rows.length) {
    await enqueueDispatch(rows[0].order_id);
  }
}


/**
 * Accept a rider offer.
 */
export async function acceptOffer(
  riderId: string,
  offerId: string
) {

  const [pre] = await query(
    `SELECT order_id
     FROM offers
     WHERE id=$1 AND rider_id=$2`,
    [offerId, riderId]
  );

  if (!pre) {
    throw errors.notFound('Offer');
  }

  let newlyAccepted = false;

  const result = await tx(async c => {

    // Lock rider first.
    const rider = (
      await c.query(
        `SELECT capacity
         FROM users
         WHERE id=$1 AND role='rider'
         FOR UPDATE`,
        [riderId]
      )
    ).rows[0];

    // Lock order second.
    const order = (
      await c.query(
        `SELECT status, rider_id
         FROM orders
         WHERE id=$1
         FOR UPDATE`,
        [pre.order_id]
      )
    ).rows[0];

    // Lock offer third.
    const offer = (
      await c.query(
        `SELECT status, (expires_at <= now()) AS expired
         FROM offers
         WHERE id=$1
         FOR UPDATE`,
        [offerId]
      )
    ).rows[0];

    if (!rider || !order || !offer) {
      throw errors.notFound('Offer, order or rider');
    }

    // Idempotent retry.
    if (offer.status === 'ACCEPTED') {
      return {
        offer_id: offerId,
        order_id: pre.order_id,
        status: 'ACCEPTED'
      };
    }

    if (
      offer.status === 'EXPIRED' ||
      (offer.status === 'PENDING' && offer.expired)
    ) {
      throw new AppError(
        410,
        'OFFER_EXPIRED',
        'Offer expired; the order has been or will be offered to another rider'
      );
    }

    if (offer.status !== 'PENDING') {
      throw errors.conflict(
        'OFFER_NOT_AVAILABLE',
        `Offer is ${offer.status}`
      );
    }

    if (order.status !== 'READY' || order.rider_id) {
      throw errors.conflict(
        'ORDER_UNAVAILABLE',
        'Order is no longer available'
      );
    }

    // Check rider capacity.
    if (
      (await riderLoad(c, riderId, offerId)) >= rider.capacity
    ) {
      throw errors.conflict(
        'CAPACITY_EXCEEDED',
        'Rider is at capacity'
      );
    }

    await c.query(
      `UPDATE offers
       SET status='ACCEPTED', responded_at=now()
       WHERE id=$1`,
      [offerId]
    );

    await c.query(
      `UPDATE orders
       SET rider_id=$2, updated_at=now()
       WHERE id=$1`,
      [pre.order_id, riderId]
    );

    await c.query(
      `INSERT INTO order_events
       (order_id, type, actor_id, data)
       VALUES ($1,'RIDER_ASSIGNED',$2,$3)`,
      [
        pre.order_id,
        riderId,
        JSON.stringify({ offer_id: offerId })
      ]
    );

    newlyAccepted = true;

    return {
      offer_id: offerId,
      order_id: pre.order_id,
      status: 'ACCEPTED'
    };
  });

  // Publish only after the transaction commits.
  if (newlyAccepted) {
    await publishOrderEvent(
      pre.order_id,
      'rider_assigned',
      { rider_id: riderId }
    );
  }

  return result;
}


/**
 * Decline a rider offer.
 */
export async function declineOffer(
  riderId: string,
  offerId: string
) {

  const [pre] = await query(
    `SELECT order_id
     FROM offers
     WHERE id=$1 AND rider_id=$2`,
    [offerId, riderId]
  );

  if (!pre) {
    throw errors.notFound('Offer');
  }

  const rows = await tx(async c => {

    // Follow the same lock order.
    await c.query(
      `SELECT id FROM users
       WHERE id=$1 AND role='rider'
       FOR UPDATE`,
      [riderId]
    );

    await c.query(
      `SELECT id FROM orders
       WHERE id=$1
       FOR UPDATE`,
      [pre.order_id]
    );

    const declined = await c.query(
      `UPDATE offers
       SET status='DECLINED', responded_at=now()
       WHERE id=$1
         AND rider_id=$2
         AND status='PENDING'
         AND expires_at > now()
       RETURNING order_id, id`,
      [offerId, riderId]
    );

    if (!declined.rowCount) {
      throw errors.conflict(
        'OFFER_NOT_AVAILABLE',
        'Offer is not pending'
      );
    }

    await c.query(
      `INSERT INTO order_events
       (order_id, type, actor_id, data)
       VALUES ($1,'OFFER_DECLINED',$2,$3)`,
      [
        pre.order_id,
        riderId,
        JSON.stringify({ offer_id: offerId })
      ]
    );

    return declined.rows;
  });

  await enqueueDispatch(rows[0].order_id);

  return {
    offer_id: offerId,
    status: 'DECLINED'
  };
}


/**
 * Safety net:
 * Recover missed dispatch jobs and expired offers.
 */
export async function sweep() {

  // Expire overdue offers.
  await query(
    `WITH ex AS (
       UPDATE offers
       SET status='EXPIRED', responded_at=now()
       WHERE status='PENDING'
         AND expires_at <= now()
       RETURNING id, order_id, rider_id
     )
     INSERT INTO order_events (order_id, type, data)
     SELECT
       order_id,
       'OFFER_EXPIRED',
       jsonb_build_object(
         'offer_id', id,
         'rider_id', rider_id
       )
     FROM ex`
  );

  // Find READY orders without an active offer or assigned rider.
  const stuck = await query(
    `SELECT o.id
     FROM orders o
     WHERE o.status='READY'
       AND o.rider_id IS NULL
       AND NOT EXISTS (
         SELECT 1
         FROM offers f
         WHERE f.order_id=o.id
           AND f.status IN ('PENDING','ACCEPTED')
       )
     ORDER BY o.updated_at
     LIMIT 300`
  );

  await Promise.all(
    stuck.map((s: any) => enqueueDispatch(s.id))
  );
}