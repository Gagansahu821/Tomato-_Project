import Fastify from 'fastify';
import cors from '@fastify/cors';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { config } from './config';
import { AppError } from './errors';
import { orderRoutes } from './modules/orders/routes';
import { evalRoutes } from './modules/eval/routes';

export async function buildApp() {
  const app = Fastify({ logger: { level: 'info' }, bodyLimit: 1_000_000 });

  await app.register(cors);
  await app.register(swagger, {
    openapi: {
      info: { title: 'Tomato Delivery API', version: '1.0.0' },
      components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } } },
    },
  });
  await app.register(swaggerUi, { routePrefix: '/docs' });

  // One consistent error shape for everything.
  app.setErrorHandler((err: any, _req, reply) => {
    if (err instanceof AppError) {
      return reply.code(err.status).send({ error: { code: err.code, message: err.message, details: err.details ?? null } });
    }
    if (err.validation) {
      return reply.code(400).send({ error: { code: 'VALIDATION_ERROR', message: err.message, details: err.validation } });
    }
    if (err.statusCode && err.statusCode < 500) {
      return reply.code(err.statusCode).send({ error: { code: err.code ?? 'BAD_REQUEST', message: err.message, details: null } });
    }
    app.log.error(err);
    return reply.code(500).send({ error: { code: 'INTERNAL', message: 'Internal server error', details: null } });
  });

  app.setNotFoundHandler((_req, reply) =>
    reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Route not found', details: null } }));

  app.get('/health', async () => ({ ok: true }));

  await app.register(orderRoutes);
  if (config.evalEnabled) await app.register(evalRoutes);

  return app;
}