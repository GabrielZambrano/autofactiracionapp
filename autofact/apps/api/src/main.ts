import crypto from 'node:crypto';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import jwt from '@fastify/jwt';
import multipart from '@fastify/multipart';
import { config } from './config.js';
import { db } from './lib.js';
import { routes } from './routes.js';
import { runBillingScheduler } from './scheduler.js';
import { syncSriDocuments } from './sri-downloader.js';
import { runNotificationMonitor } from './notification-monitor.js';
import { startPortalSyncWorker } from './portal-sync.js';

const app = Fastify({ logger: { redact: ['req.headers.authorization', 'req.body.password'] }, genReqId: () => crypto.randomUUID() });
await app.register(cors, { origin: config.WEB_ORIGIN }); await app.register(helmet); await app.register(jwt, { secret: config.JWT_SECRET }); await app.register(multipart, { limits: { fileSize: 2_000_000, files: 1 } });
app.addHook('onRequest', async (req, reply) => { if ((req.routeOptions.config as { public?: boolean })?.public || req.url === '/health') return; try { await req.jwtVerify(); const token = req.headers.authorization?.replace('Bearer ', '') ?? ''; const hash = crypto.createHash('sha256').update(token).digest('hex'); const session = await db.session.findUnique({ where: { tokenHash: hash } }); if (!session || session.revokedAt || session.expiresAt < new Date()) throw new Error(); } catch { return reply.code(401).send({ message: 'Sesión inválida' }); } });
app.get('/health', { config: { public: true } }, async () => ({ status: 'ok', sriProvider: config.SRI_PROVIDER, sriEnvironment: config.SRI_ENVIRONMENT }));
await app.register(routes, { prefix: '/api/v1' });
app.setErrorHandler((error, _req, reply) => { const e = error as Error & { statusCode?: number; issues?: unknown }; app.log.error({ err: error }, 'request failed'); reply.code(e.statusCode ?? (e.name === 'ZodError' ? 400 : 500)).send({ message: e.name === 'ZodError' ? 'Datos inválidos' : e.message }); });
await app.listen({ port: config.PORT, host: '0.0.0.0' });
await runBillingScheduler(app);
const schedulerTimer = setInterval(() => void runBillingScheduler(app), 15_000);
const syncReceived = async () => {
  try { const result = await syncSriDocuments(); app.log.info({ result }, 'SRI received and issued documents synchronized'); }
  catch (error) { app.log.error({ err: error }, 'SRI received document synchronization failed'); }
};
void syncReceived();
const sriSyncTimer = setInterval(() => void syncReceived(), config.SRI_DOWNLOADER_SYNC_INTERVAL_MS);
void runNotificationMonitor(app.log);
const notificationTimer = setInterval(() => void runNotificationMonitor(app.log), 5 * 60_000);
const portalSyncTimer = startPortalSyncWorker(app.log);
process.on('SIGTERM', async () => { clearInterval(schedulerTimer); clearInterval(sriSyncTimer); clearInterval(notificationTimer); clearInterval(portalSyncTimer); await app.close(); await db.$disconnect(); });
