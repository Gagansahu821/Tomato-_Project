import { FastifyInstance } from 'fastify';
import { authenticate } from '../../auth';
import { errors } from '../../errors';
import { orderChannel } from '../../events';
import { locChannel } from '../locations/store';
import { computeEta, Pt } from './eta';
import { subscribe } from './hub';
import { buildSnapshot, canView, loadTrackingRow } from './snapshot';

export async function trackingRoutes(app: FastifyInstance) {
  app.get('/api/orders/:id/track', {
    preHandler: authenticate(),
    schema: {
      tags: ['tracking'], security: [{ bearer: [] }],
      description:
        'Server-Sent Events. Events: snapshot (on connect), status, location (with eta), eta (every 15s), end. ' +
        'Auth via Authorization header or ?token= (EventSource cannot set headers).',
      params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } } },
      querystring: { type: 'object', properties: { token: { type: 'string' } } },
    },
  }, async (req, reply) => {
    const { id } = req.params as any;
    const row = await loadTrackingRow(id);
    if (!row) throw errors.notFound('Order');
    if (!canView(req.user!, row)) throw errors.forbidden('You cannot track this order');

    // From here we own the socket (errors above are still normal JSON errors).
    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
      'access-control-allow-origin': '*',
    });
    raw.write('retry: 3000\n\n');

    const rest: Pt = { lat: row.rest_lat ?? row.delivery_lat, lng: row.rest_lng ?? row.delivery_lng };
    const cust: Pt = { lat: row.delivery_lat, lng: row.delivery_lng };
    const ctx = { status: row.status as string, riderId: null as string | null, rider: null as Pt | null };

    let closed = false;
    let unsubOrder: (() => Promise<void>) | null = null;
    let unsubRider: (() => Promise<void>) | null = null;

    const send = (event: string, data: unknown) => {
      if (!closed && !raw.writableEnded) raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    const etaNow = () => computeEta({ status: ctx.status, rider: ctx.rider, restaurant: rest, customer: cust });

    const finish = async () => {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      await unsubOrder?.();
      await unsubRider?.();
      if (!raw.writableEnded) raw.end();
    };
    raw.on('close', () => { void finish(); });

    const watchRider = async (riderId: string | null) => {
      if (riderId === ctx.riderId) return;
      await unsubRider?.();
      unsubRider = null;
      ctx.riderId = riderId;
      ctx.rider = null;
      if (!riderId) return;
      unsubRider = await subscribe(locChannel(riderId), msg => {
        const p = JSON.parse(msg);
        ctx.rider = { lat: p.lat, lng: p.lng };
        send('location', { lat: p.lat, lng: p.lng, ts: p.ts, eta: etaNow() });
      });
    };

    // Subscribe BEFORE the snapshot so nothing falls in the gap.
    unsubOrder = await subscribe(orderChannel(id), async () => {
      const snap = await buildSnapshot(id);
      if (!snap || closed) return;
      ctx.status = snap.status;
      await watchRider(snap.rider_id);
      if (snap.rider) ctx.rider = { lat: snap.rider.lat, lng: snap.rider.lng };
      send('status', snap);
      if (snap.status === 'DELIVERED' || snap.status === 'CANCELLED') {
        send('end', { reason: snap.status });
        await finish();
      }
    });

    const snap = await buildSnapshot(id);
    if (snap) {
      ctx.status = snap.status;
      await watchRider(snap.rider_id);
      if (snap.rider) ctx.rider = { lat: snap.rider.lat, lng: snap.rider.lng };
      send('snapshot', snap);
      if (snap.status === 'DELIVERED' || snap.status === 'CANCELLED') {
        send('end', { reason: snap.status });
        await finish();
      }
    }

    // Heartbeat keeps proxies from closing the stream and lets the ETA tick down with no new pings.
    const timer = setInterval(() => {
      if (raw.writableEnded) return;
      raw.write(': ping\n\n');
      send('eta', { eta: etaNow(), ts: Date.now() });
    }, 15_000);
  });
}