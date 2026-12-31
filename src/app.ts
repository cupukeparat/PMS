import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import fastify, { type FastifyInstance } from 'fastify';
import { hasZodFastifySchemaValidationErrors, jsonSchemaTransform, serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { tenantRoutes, type Deps } from './context.ts';
import { AppError, fromPgError } from './errors.ts';
import { authRoutes } from './modules/auth.ts';
import { financeRoutes } from './modules/finance.ts';
import { folioRoutes } from './modules/folio.ts';
import { housekeepingRoutes } from './modules/housekeeping.ts';
import { listingRoutes } from './modules/listing.ts';
import { platformRoutes } from './modules/platform.ts';
import { propertyRoutes } from './modules/properties.ts';
import { publicRoutes } from './modules/public.ts';
import { rateRoutes } from './modules/rates.ts';
import { reservationRoutes } from './modules/reservations.ts';
import { roomRoutes } from './modules/rooms.ts';
import { TaskNotifier } from './modules/task-notice.ts';
import { whatsappRoutes } from './modules/whatsapp.ts';

export async function buildApp(deps: Deps, opts: { logger?: boolean; authRateLimit?: boolean } = {}): Promise<FastifyInstance> {
  const app = fastify({ logger: opts.logger ?? false, trustProxy: deps.config.trustProxy });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  app.setErrorHandler((error, req, reply) => {
    const send = (status: number, code: string, message: string, details?: unknown) =>
      reply.status(status).send({ error: { code, message, ...(details !== undefined && { details }) } });
    if (hasZodFastifySchemaValidationErrors(error))
      return send(400, 'validation_error', 'Data yang dikirim tidak valid',
        error.validation.map((v) => ({ path: v.instancePath, message: v.message })));
    const e = error instanceof AppError ? error : fromPgError(error);
    if (e) return send(e.status, e.code, e.message, e.details);
    const status = (error as { statusCode?: number }).statusCode ?? 500;
    if (status === 429) return send(429, 'rate_limited', 'Terlalu banyak percobaan, coba lagi sebentar');
    if (status < 500) return send(status, 'bad_request', (error as Error).message);
    req.log.error(error);
    return send(500, 'internal_error', 'Terjadi kesalahan di server');
  });
  app.setNotFoundHandler((_req, reply) => reply.status(404).send({ error: { code: 'not_found', message: 'Alamat API tidak ada' } }));

  if (opts.authRateLimit !== false) await app.register(rateLimit, { global: false });
  await app.register(swagger, {
    openapi: {
      info: { title: 'API PMS Hotel', version: '0.1.0', description: 'Semua jumlah uang berupa bilangan bulat satuan terkecil mata uang (IDR = rupiah).' },
      components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } } },
    },
    transform: jsonSchemaTransform,
  });
  await app.register(swaggerUi, { routePrefix: '/docs' });

  app.get('/health', { schema: { hide: true } }, async () => { await deps.db.pool.query('select 1'); return { ok: true }; });
  authRoutes(app, deps);
  platformRoutes(app, deps);
  const route = tenantRoutes(app, deps);
  propertyRoutes(app, route, deps);
  roomRoutes(route);
  const notifier = new TaskNotifier(deps);
  app.addHook('onClose', async () => notifier.stop());
  housekeepingRoutes(route, notifier);
  whatsappRoutes(route, deps);
  rateRoutes(route);
  reservationRoutes(route);
  folioRoutes(route);
  financeRoutes(route);
  listingRoutes(route);
  publicRoutes(app, deps);
  return app;
}
