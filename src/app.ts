import Fastify from 'fastify';
import cors from '@fastify/cors';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { config } from './config';
import { AppError } from './errors';
import { orderRoutes } from './modules/orders/routes';
import { evalRoutes } from './modules/eval/routes';
import { paymentRoutes } from './modules/payments/routes';
import { locationRoutes } from './modules/locations/routes';
import { dispatchRoutes } from './modules/dispatch/routes';
// ...after locationRoutes:
import { trackingRoutes } from './modules/tracking/routes';
import { supportRoutes } from './modules/support/routes';
// ...after dispatchRoutes:
  import rateLimit from '@fastify/rate-limit';
import jwt from 'jsonwebtoken';
import { redis } from './redis';
declare module 'fastify' {
  interface FastifyRequest { rawBody?: string }
}
export async function buildApp() {
  const app = Fastify({ logger: { level: 'info' }, bodyLimit: 1_000_000,trustProxy:true });
  await app.register(paymentRoutes);
  await app.register(locationRoutes);
  await app.register(dispatchRoutes);
  await app.register(cors);
  await app.register(trackingRoutes);
  await app.register(supportRoutes);
    app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
    (req as any).rawBody = body as string;
    if (!body) return done(null, undefined);
    try {
      done(null, JSON.parse(body as string));
    } catch {
      done(new AppError(400, 'INVALID_JSON', 'Malformed JSON body'), undefined);
    }
  });
  await app.register(swagger, {
    openapi: {
      info: { title: 'Tomato Delivery API', version: '1.0.0' },
      components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } } },
    },
  });
    if (config.rateLimitEnabled) {
    await app.register(rateLimit, {
      global: true,
      max: config.rateLimitMax,
      timeWindow: '1 minute',
      redis,                    // shared counters across instances
      nameSpace: 'rl:',
      skipOnError: true,        // if Redis hiccups, fail open rather than take the API down
      // Verified JWT subject, so one user can't exhaust another's budget, and rotating fake tokens doesn't help.
      keyGenerator: req => {
        const h = req.headers.authorization;
        if (h?.startsWith('Bearer ')) {
          try { return 'u:' + (jwt.verify(h.slice(7), config.jwtSecret) as any).sub; } catch { /* fall through */ }
        }
        return 'ip:' + req.ip;
      },
      // Webhook is protected by its signature; eval hooks are test-only.
      allowList: req => /^\/(docs|health|api\/payments|api\/eval)/.test(req.url),
      errorResponseBuilder: (_req, ctx) =>
        Object.assign(new Error(`Too many requests. Retry in ${Math.ceil(ctx.ttl / 1000)}s`),
          { statusCode: 429, code: 'RATE_LIMITED' }),
    });
  }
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