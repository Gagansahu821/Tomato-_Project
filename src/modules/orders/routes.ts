import { FastifyInstance } from 'fastify';
import crypto from 'crypto';
import { authenticate } from '../../auth';
import { query, tx } from '../../db';
import { AppError, errors } from '../../errors';
import { assertTransition, Status } from '../../stateMachine';
import { enqueueDispatch } from '../../queue';
import { publishOrderEvent } from '../../events';
const COLS = `id, customer_id, restaurant_id, rider_id, status, payment_status, items,
  total::float8 AS total, delivery_lat, delivery_lng, request_hash, created_at, updated_at`;

const present = ({ request_hash, ...o }: any) => o;

const orderBody = {
  type: 'object',
  required: ['restaurant_id', 'items', 'delivery'],
  additionalProperties: false,
  properties: {
    restaurant_id: { type: 'string', format: 'uuid' },
    items: {
      type: 'array', minItems: 1, maxItems: 50,
      items: {
        type: 'object', required: ['name', 'price', 'qty'], additionalProperties: false,
        properties: {
          name: { type: 'string', minLength: 1 },
          price: { type: 'number', minimum: 0 },
          qty: { type: 'integer', minimum: 1, maximum: 20 },
        },
      },
    },
    delivery: {
      type: 'object', required: ['lat', 'lng'], additionalProperties: false,
      properties: {
        lat: { type: 'number', minimum: -90, maximum: 90 },
        lng: { type: 'number', minimum: -180, maximum: 180 },
      },
    },
  },
};

export async function orderRoutes(app: FastifyInstance) {
  // ---------- Create (idempotent) ----------
  app.post('/api/orders', {
    preHandler: authenticate('customer'),
    schema: {
      tags: ['orders'], security: [{ bearer: [] }],
      headers: {
        type: 'object', required: ['idempotency-key'],
        properties: { 'idempotency-key': { type: 'string', minLength: 8, maxLength: 128 } },
      },
      body: orderBody,
    },
  }, async (req, reply) => {
    const body = req.body as any;
    const key = req.headers['idempotency-key'] as string;
    const customerId = req.user!.id;
    const hash = crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex');

    const restaurant = await query(`SELECT id FROM users WHERE id=$1 AND role='restaurant'`, [body.restaurant_id]);
    if (!restaurant.length) throw errors.validation('Unknown restaurant_id');

    const total = body.items.reduce((s: number, i: any) => s + i.price * i.qty, 0);

    const result = await tx(async c => {
      // The UNIQUE(customer_id, idempotency_key) makes this race-safe:
      // two parallel requests with the same key -> exactly one insert wins.
      const ins = await c.query(
        `INSERT INTO orders (customer_id, restaurant_id, items, total, delivery_lat, delivery_lng,
                             idempotency_key, request_hash)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (customer_id, idempotency_key) DO NOTHING
         RETURNING ${COLS}`,
        [customerId, body.restaurant_id, JSON.stringify(body.items), total.toFixed(2),
         body.delivery.lat, body.delivery.lng, key, hash],
      );
      if (ins.rowCount) {
        await c.query(
          `INSERT INTO order_events (order_id, type, to_status, actor_id) VALUES ($1,'ORDER_PLACED','PLACED',$2)`,
          [ins.rows[0].id, customerId],
        );
        return { order: ins.rows[0], replay: false };
      }
      const existing = await c.query(
        `SELECT ${COLS} FROM orders WHERE customer_id=$1 AND idempotency_key=$2`, [customerId, key]);
      return { order: existing.rows[0], replay: true };
    });

    if (result.order.request_hash !== hash) {
      throw new AppError(422, 'IDEMPOTENCY_KEY_REUSED', 'Idempotency-Key was used with a different request body');
    }
    return reply.code(result.replay ? 200 : 201).send(present(result.order));
  });

  // ---------- Read ----------
  app.get('/api/orders/:id', {
    preHandler: authenticate(),
    schema: {
      tags: ['orders'], security: [{ bearer: [] }],
      params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } } },
    },
  }, async req => {
    const { id } = req.params as any;
    const [o] = await query(`SELECT ${COLS} FROM orders WHERE id=$1`, [id]);
    if (!o) throw errors.notFound('Order');
    const u = req.user!;
    const allowed =
      u.role === 'admin' ||
      (u.role === 'customer' && o.customer_id === u.id) ||
      (u.role === 'restaurant' && o.restaurant_id === u.id) ||
      (u.role === 'rider' && o.rider_id === u.id);
    if (!allowed) throw errors.forbidden('You cannot view this order');
    return present(o);
  });

  // ---------- Status transitions ----------
  // ---------- Status transitions ----------
app.post('/api/orders/:id/status', {
  preHandler: authenticate(),
  schema: {
    tags: ['orders'],
    security: [{ bearer: [] }],
    params: {
      type: 'object',
      properties: {
        id: { type: 'string', format: 'uuid' },
      },
    },
    body: {
      type: 'object',
      required: ['status'],
      additionalProperties: false,
      properties: {
        status: {
          type: 'string',
          enum: ['ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'],
        },
      },
    },
  },
}, async req => {
  const { id } = req.params as any;
  const to = (req.body as any).status as Status;
  const u = req.user!;

  const out = await tx(async c => {
    const r = await c.query(
      `SELECT ${COLS} FROM orders WHERE id=$1 FOR UPDATE`,
      [id]
    );

    const o = r.rows[0];

    if (!o) throw errors.notFound('Order');

    if (u.role === 'customer' && o.customer_id !== u.id) {
      throw errors.forbidden();
    }

    if (u.role === 'restaurant' && o.restaurant_id !== u.id) {
      throw errors.forbidden();
    }

    if (u.role === 'rider' && o.rider_id !== u.id) {
      throw errors.forbidden('Order is not assigned to you');
    }

    assertTransition(o.status, to, u.role);

    if (to === 'ACCEPTED' && o.payment_status !== 'PAID') {
      throw errors.conflict(
        'PAYMENT_REQUIRED',
        'Order cannot be accepted before payment succeeds'
      );
    }

    if (to === 'CANCELLED') {
      await c.query(
        `UPDATE offers
         SET status='CANCELLED', responded_at=now()
         WHERE order_id=$1 AND status IN ('PENDING','ACCEPTED')`,
        [id]
      );
    }

    const upd = await c.query(
      `UPDATE orders
       SET status=$2, updated_at=now()
       WHERE id=$1
       RETURNING ${COLS}`,
      [id, to]
    );

    await c.query(
      `INSERT INTO order_events
       (order_id, type, from_status, to_status, actor_id)
       VALUES ($1,'STATUS_CHANGED',$2,$3,$4)`,
      [id, o.status, to, u.id]
    );

    return present(upd.rows[0]);
  });

  // Dispatch only after the transaction successfully commits.
  if (to === 'READY') {
        await publishOrderEvent(id, 'status', { status: to });
    await enqueueDispatch(id).catch((e:unknown) => {
      req.log.error(e, 'Dispatch enqueue failed');
    });
  }

  return out;
});
}