import { FastifyInstance } from 'fastify';
import { authenticate } from '../../auth';
import { query } from '../../db';
import { errors } from '../../errors';
import { acceptOffer, declineOffer } from './service';

const riderParams = {
  type: 'object',
  properties: { id: { type: 'string', format: 'uuid' }, offerId: { type: 'string', format: 'uuid' } },
};

export async function dispatchRoutes(app: FastifyInstance) {
  app.get('/api/riders/:id/offers', {
    preHandler: authenticate('rider', 'admin'),
    schema: { tags: ['dispatch'], security: [{ bearer: [] }], params: riderParams },
  }, async req => {
    const { id } = req.params as any;
    if (req.user!.role === 'rider' && id !== req.user!.id) throw errors.forbidden();
    const offers = await query(
      `SELECT id AS offer_id, order_id, expires_at FROM offers
       WHERE rider_id=$1 AND status='PENDING' AND expires_at > now() ORDER BY created_at`, [id]);
    return { offers };
  });

  app.post('/api/riders/:id/offers/:offerId/accept', {
    preHandler: authenticate('rider'),
    schema: { tags: ['dispatch'], security: [{ bearer: [] }], params: riderParams },
  }, async req => {
    const { id, offerId } = req.params as any;
    if (id !== req.user!.id) throw errors.forbidden();
    return acceptOffer(id, offerId);
  });

  app.post('/api/riders/:id/offers/:offerId/decline', {
    preHandler: authenticate('rider'),
    schema: { tags: ['dispatch'], security: [{ bearer: [] }], params: riderParams },
  }, async req => {
    const { id, offerId } = req.params as any;
    if (id !== req.user!.id) throw errors.forbidden();
    return declineOffer(id, offerId);
  });
}