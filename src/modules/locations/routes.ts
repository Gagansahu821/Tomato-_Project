import { FastifyInstance } from 'fastify';
import { authenticate } from '../../auth';
import { errors } from '../../errors';
import { getLocation, recordPing } from './store';

export async function locationRoutes(app: FastifyInstance) {
  app.post('/api/riders/:id/location', {
    preHandler: authenticate('rider'),
    schema: {
      tags: ['riders'], security: [{ bearer: [] }],
      params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } } },
      body: {
        type: 'object', required: ['lat', 'lng'], additionalProperties: false,
        properties: {
          lat: { type: 'number', minimum: -85, maximum: 85 },   // Redis GEO limit
          lng: { type: 'number', minimum: -180, maximum: 180 },
        },
      },
    },
  }, async req => {
    const { id } = req.params as any;
    if (id !== req.user!.id) throw errors.forbidden('Riders can only update their own location');
    const { lat, lng } = req.body as any;
    const ts = await recordPing(id, lat, lng);   // server stamps time, so clients can't spoof "fresh"
    return { ok: true, received_at: ts };
  });

  app.get('/api/riders/:id/location', {
    preHandler: authenticate('rider', 'admin'),
    schema: {
      tags: ['riders'], security: [{ bearer: [] }],
      params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } } },
    },
  }, async req => {
    const { id } = req.params as any;
    if (req.user!.role === 'rider' && id !== req.user!.id) throw errors.forbidden();
    const loc = await getLocation(id);
    if (!loc) throw errors.notFound('Rider location');
    return loc;
  });
}