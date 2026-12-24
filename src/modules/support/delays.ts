import { query } from '../../db';
import { getLocation } from '../locations/store';

// Seconds a stage may take before it counts as a delay.
export const THRESHOLDS = {
  payment: 180,
  prep: 1200,
  dispatch: 120,
  pickup: 600,
  transit: 1800,
};

export const REASON_TEXT: Record<string, string> = {
  PAYMENT_DELAY: 'payment confirmation is taking longer than usual',
  RESTAURANT_PREP_DELAY: 'the restaurant is taking longer than usual to prepare the food',
  NO_RIDER_AVAILABLE: 'we are still finding a rider nearby',
  RIDER_REJECTIONS: 'nearby riders did not accept in time, so it was offered to the next rider',
  RIDER_PICKUP_WAIT: 'the rider is taking longer than expected to reach the restaurant',
  TRANSIT_DELAY: 'the delivery is taking longer than expected on the road',
  RIDER_OFFLINE: "we have lost the rider's live location",
};

interface OrderRecord {
  id: string;
  status: string;
  created_at: Date;
  rider_id: string | null;
}

interface Ev {
  type: string;
  to_status: string | null;
  created_at: Date;
}

interface OrderEvent extends Ev {
  order_id: string;
}

const sec = (a: Date, b: Date) =>
  Math.round((b.getTime() - a.getTime()) / 1000);

export function classifyEvents(
  order: { status: string; created_at: Date },
  events: Ev[],
  opts: { riderOnline?: boolean | null; now?: Date } = {},
) {
  const now = opts.now ?? new Date();

  const at = (f: (e: Ev) => boolean) =>
    events.find(f)?.created_at;

  const placed = order.created_at;
  const paid = at(e => e.type === 'PAYMENT_SUCCEEDED');
  const accepted = at(e => e.to_status === 'ACCEPTED');
  const ready = at(e => e.to_status === 'READY');
  const assigned = at(e => e.type === 'RIDER_ASSIGNED');
  const picked = at(e => e.to_status === 'PICKED_UP');
  const delivered = at(e => e.to_status === 'DELIVERED');

  const s = order.status;

  const offers = {
    created: events.filter(e => e.type === 'OFFER_CREATED').length,
    expired: events.filter(e => e.type === 'OFFER_EXPIRED').length,
    declined: events.filter(e => e.type === 'OFFER_DECLINED').length,
  };

  const stage = (
    start: Date | undefined,
    end: Date | undefined,
    running: boolean,
  ) => {
    if (!start) return null;

    const stop = end ?? (running ? now : null);

    return stop ? sec(start, stop) : null;
  };

  const durations = {
    payment: stage(placed, paid, s === 'PLACED' && !paid),
    prep: stage(accepted, ready, s === 'ACCEPTED'),
    dispatch: stage(ready, assigned, s === 'READY' && !assigned),
    pickup: stage(assigned, picked, s === 'READY' && !!assigned),
    transit: stage(picked, delivered, s === 'PICKED_UP'),
  };

  const stageCode: Record<string, string> = {
    payment: 'PAYMENT_DELAY',
    prep: 'RESTAURANT_PREP_DELAY',
    dispatch: 'NO_RIDER_AVAILABLE',
    pickup: 'RIDER_PICKUP_WAIT',
    transit: 'TRANSIT_DELAY',
  };

  const reasons: {
    code: string;
    stage: string;
    seconds: number;
    excess_seconds: number;
  }[] = [];

  for (const [st, d] of Object.entries(durations)) {
    if (d == null) continue;

    const excess = d - THRESHOLDS[st as keyof typeof THRESHOLDS];

    if (excess <= 0) continue;

    let code = stageCode[st];

    if (
      st === 'dispatch' &&
      offers.expired + offers.declined >= 2
    ) {
      code = 'RIDER_REJECTIONS';
    }

    reasons.push({
      code,
      stage: st,
      seconds: d,
      excess_seconds: excess,
    });
  }

  if (
    opts.riderOnline === false &&
    (s === 'PICKED_UP' || (s === 'READY' && !!assigned))
  ) {
    reasons.push({
      code: 'RIDER_OFFLINE',
      stage: s === 'PICKED_UP' ? 'transit' : 'pickup',
      seconds: 0,
      excess_seconds: Number.MAX_SAFE_INTEGER,
    });
  }

  reasons.sort(
    (a, b) => b.excess_seconds - a.excess_seconds,
  );

  return {
    late: reasons.length > 0,
    primary: reasons[0]?.code ?? 'ON_TIME',
    reasons,
    offers,
    durations,
  };
}

// Load classification for a single order.
export async function loadClassification(orderId: string) {
  const [o] = await query<OrderRecord>(
    `SELECT id, status, created_at, rider_id
     FROM orders
     WHERE id = $1`,
    [orderId],
  );

  if (!o) return null;

  const events = await query<Ev>(
    `SELECT type, to_status, created_at
     FROM order_events
     WHERE order_id = $1
     ORDER BY created_at, id`,
    [orderId],
  );

  let riderOnline: boolean | null = null;

  if (o.rider_id) {
    riderOnline = (await getLocation(o.rider_id))?.online ?? false;
  }

  return classifyEvents(o, events, { riderOnline });
}

/** Ops view: classify recent non-cancelled orders in bulk. */
export async function opsDelayReport(hours: number) {
  const orders = await query<OrderRecord>(
    `SELECT id, status, created_at, rider_id
     FROM orders
     WHERE created_at > now() - make_interval(hours => $1)
       AND status <> 'CANCELLED'
     ORDER BY created_at DESC
     LIMIT 500`,
    [hours],
  );

  if (!orders.length) {
    return {
      window_hours: hours,
      orders_checked: 0,
      late_orders: 0,
      by_reason: {},
      orders: [],
    };
  }

  const evs = await query<OrderEvent>(
    `SELECT order_id, type, to_status, created_at
     FROM order_events
     WHERE order_id = ANY($1)
     ORDER BY created_at, id`,
    [orders.map(o => o.id)],
  );

  const byOrder = new Map<string, Ev[]>();

  for (const e of evs) {
    const list = byOrder.get(e.order_id) ?? [];

    list.push(e);
    byOrder.set(e.order_id, list);
  }

  const lateOrders: {
    order_id: string;
    status: string;
    primary_reason: string;
    reasons: ReturnType<typeof classifyEvents>['reasons'];
    offers: ReturnType<typeof classifyEvents>['offers'];
  }[] = [];

  const by_reason: Record<string, number> = {};

  for (const o of orders) {
    const c = classifyEvents(
      o,
      byOrder.get(o.id) ?? [],
    );

    if (!c.late) continue;

    by_reason[c.primary] = (by_reason[c.primary] ?? 0) + 1;

    lateOrders.push({
      order_id: o.id,
      status: o.status,
      primary_reason: c.primary,
      reasons: c.reasons,
      offers: c.offers,
    });
  }

  return {
    window_hours: hours,
    orders_checked: orders.length,
    late_orders: lateOrders.length,
    by_reason,
    orders: lateOrders,
  };
}