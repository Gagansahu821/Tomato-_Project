import { FastifyInstance } from 'fastify';
import { config } from '../../config';
import { tx } from '../../db';
import { AppError, errors } from '../../errors';
import { verifySignature } from './signature';
import { publishOrderEvent } from '../../events';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function paymentRoutes(app: FastifyInstance) {
  app.post('/api/payments/webhook', {
    schema: { tags: ['payments'], description: 'Signed payment provider webhook (HMAC-SHA256, t=...,v1=...)' },
  }, async req => {
    // 1. Authenticity first, on the raw body.
    verifySignature(
      req.headers['x-signature'] as string | undefined,
      req.rawBody ?? '',
      config.webhookSecret,
      config.webhookToleranceSec,
    );

    // 2. Only now do we trust the payload enough to validate it.
    const evt = req.body as any;
    if (!evt || typeof evt.id !== 'string' || !evt.id || typeof evt.type !== 'string') {
      throw errors.validation('Event needs string id and type');
    }
    if (evt.type !== 'payment.succeeded') return { received: true, result: 'ignored' };

    const orderId = evt.data?.order_id;
    const amount = evt.data?.amount;
    if (typeof orderId !== 'string' || !UUID.test(orderId)) throw errors.validation('data.order_id must be a UUID');
    if (typeof amount !== 'number' || !(amount > 0)) throw errors.validation('data.amount must be a positive number');

    // 3. Process atomically and idempotently.
    const result = await tx(async c => {
      // Lock the order first: parallel deliveries of the same event queue up here,
      // so the second one always sees the first one's payment_events row.
      const r = await c.query(
        `SELECT id, status, payment_status, total::float8 AS total FROM orders WHERE id=$1 FOR UPDATE`,
        [orderId],
      );
      const o = r.rows[0];
      if (!o) throw errors.notFound('Order');

      const ins = await c.query(
        `INSERT INTO payment_events (id, order_id, amount) VALUES ($1,$2,$3)
         ON CONFLICT (id) DO NOTHING RETURNING id`,
        [evt.id, orderId, amount],
      );
      if (!ins.rowCount) return 'duplicate'; // replay: acknowledged, zero side effects
    if (result === 'accepted') await publishOrderEvent(orderId, 'status', { status: 'ACCEPTED' });
      // Accept rupees (500) or minor units (50000). Rolls back the insert if wrong.
      const matches = Math.abs(amount - o.total) < 0.005 || Math.abs(amount - o.total * 100) < 0.5;
      if (!matches) throw new AppError(422, 'AMOUNT_MISMATCH', `Paid ${amount} but order total is ${o.total}`);

      if (o.payment_status === 'PAID') return 'already_paid';

      await c.query(`UPDATE orders SET payment_status='PAID', updated_at=now() WHERE id=$1`, [orderId]);
      await c.query(
        `INSERT INTO order_events (order_id, type, data) VALUES ($1,'PAYMENT_SUCCEEDED',$2)`,
        [orderId, JSON.stringify({ event_id: evt.id, amount })],
      );

      if (o.status === 'PLACED') {
        await c.query(`UPDATE orders SET status='ACCEPTED', updated_at=now() WHERE id=$1`, [orderId]);
        await c.query(
          `INSERT INTO order_events (order_id, type, from_status, to_status, data)
           VALUES ($1,'STATUS_CHANGED','PLACED','ACCEPTED','{"reason":"payment_succeeded"}')`,
          [orderId],
        );
        return 'accepted';
      }
      // e.g. customer cancelled before paying: record the money, don't resurrect the order.
      return 'paid_no_transition';
    });

    return { received: true, result };
  });
}