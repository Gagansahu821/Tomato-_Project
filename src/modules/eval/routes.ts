import { FastifyInstance } from 'fastify';
import { query } from '../../db';
import { signToken, Role } from '../../auth';
import { recordPing } from '../locations/store';

export async function evalRoutes(app: FastifyInstance) {
  app.post('/api/eval/actors', {
    schema: {
      tags: ['eval'],
      body: {
        type: 'object',
        properties: {
          riders: { type: 'integer', minimum: 0, maximum: 5000, default: 0 },
          restaurants: { type: 'integer', minimum: 0, maximum: 5000, default: 0 },
          customers: { type: 'integer', minimum: 0, maximum: 5000, default: 0 },
          near: {
            type: 'object', required: ['lat', 'lng'],
            properties: { lat: { type: 'number' }, lng: { type: 'number' } },
          },
          rider_capacity: { type: 'integer', minimum: 1, maximum: 10, default: 2 },
        },
      },
    },
  }, async req => {
    const b = req.body as any;
    const lat = b.near?.lat ?? 12.9716;
    const lng = b.near?.lng ?? 77.5946;
    const cap = b.rider_capacity ?? 2;

       async function make(role: Role, n: number) {
      if (!n) return [];
      return query(
        `INSERT INTO users (role, name, lat, lng, capacity)
         SELECT $1::text, $1::text || '-' || g, $3::float8 + (random()-0.5)*0.04,
                $4::float8 + (random()-0.5)*0.04, $5::int
         FROM generate_series(1, $2::int) g RETURNING id, capacity, lat, lng`,
        [role, n, lat, lng, cap],
      );
    }

    const [riders, restaurants, customers] = await Promise.all([
      make('rider', b.riders ?? 0), make('restaurant', b.restaurants ?? 0), make('customer', b.customers ?? 0),
    ]);
await Promise.all(
  riders.map((r: any) => recordPing(r.id, r.lat, r.lng))
);
    return {
      riders: riders.map((r: any) => ({ id: r.id, token: signToken({ id: r.id, role: 'rider' }), capacity: r.capacity })),
      restaurants: restaurants.map((r: any) => ({ id: r.id, token: signToken({ id: r.id, role: 'restaurant' }) })),
      customers: customers.map((r: any) => ({ id: r.id, token: signToken({ id: r.id, role: 'customer' }) })),
    };
  });
}