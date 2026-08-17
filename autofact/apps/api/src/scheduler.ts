import type { FastifyInstance } from 'fastify';
import { DateTime } from 'luxon';
import { db } from './lib.js';
import { notificationSettings } from './notification-settings.js';
import { notifyAlertByEmail } from './notifications.js';

let running = false;

export async function runBillingScheduler(app: FastifyInstance) {
  if (running) return;
  running = true;
  try {
    const rules = await db.driverBillingRule.findMany({
      where: { active: true, pausedAt: null, repeatWeekly: true },
      include: { driver: true },
    });
    for (const rule of rules) {
      const now = DateTime.now().setZone(rule.timezone);
      const [hour, minute] = rule.localTime.split(':').map(Number);
      const scheduled = now.startOf('day').set({ hour, minute });
      const ageMinutes = now.diff(scheduled, 'minutes').minutes;
      if (!rule.weekdays.includes(now.weekday) || ageMinutes < 0 || ageMinutes > 15) continue;
      const driver = rule.driver;
      if (driver.status !== 'ACTIVE' || driver.deletedAt || driver.billingMode === 'INACTIVE') continue;
        const environment = driver.billingMode === 'PRODUCTION' ? 'PRODUCTION' : 'TESTING';
        const key = `auto:${rule.id}:${driver.id}:${scheduled.toISO()}`;
        const execution = await db.driverBillingExecution.upsert({
          where: { idempotencyKey: key },
          create: { ruleId: rule.id, driverId: driver.id, scheduledFor: scheduled.toJSDate(), idempotencyKey: key, status: 'PROCESSING', attempts: 1 },
          update: {},
        });
        if (['COMPLETED', 'PROCESSING'].includes(execution.status) && execution.attempts > 1) continue;
        const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: process.env.ADMIN_EMAIL ?? 'admin@example.local', password: process.env.ADMIN_PASSWORD ?? 'ChangeMe123!' } });
        if (login.statusCode !== 200) throw new Error('El scheduler no pudo autenticar su cuenta operativa');
        const token = login.json().token as string;
        const response = await app.inject({
          method: 'POST', url: '/api/v1/invoices/manual',
          headers: { authorization: `Bearer ${token}`, 'idempotency-key': key, 'x-confirm-production': 'true' },
          payload: { driverId: driver.id, description: rule.description, subtotalCents: rule.amountCents, vatBps: rule.vatBps, environment, buyerMode: rule.buyerMode },
        });
        if (response.statusCode < 200 || response.statusCode >= 300) {
          const reason = response.json().message ?? `HTTP ${response.statusCode}`;
          await db.driverBillingExecution.update({ where: { id: execution.id }, data: { status: 'FAILED', blockReason: reason } });
          if ((await notificationSettings()).notifyExecutionFailures) await notifyAlertByEmail({ cooperativeId: rule.cooperativeId, driverId: driver.id, environment, deduplicationKey: `billing-execution:${execution.id}`, title: 'Falló una facturación programada', message: `No se pudo procesar la facturación programada de ${driver.legalName}: ${reason}`, kind: 'INVOICE_NOT_PROCESSED', technicalDetail: { executionId: execution.id, reason } }, app.log);
          continue;
        }
        const invoice = response.json();
        await db.driverBillingExecution.update({ where: { id: execution.id }, data: { invoiceId: invoice.id, status: invoice.status === 'AUTHORIZED' ? 'COMPLETED' : 'FAILED', blockReason: invoice.status === 'AUTHORIZED' ? null : `Factura ${invoice.status}` } });
    }

    const companyRules = await db.cooperativeInvoiceRule.findMany({
      where: { active: true, pausedAt: null },
      include: { cooperative: true },
    });
    let operationalToken: string | null = null;
    for (const rule of companyRules) {
      const now = DateTime.now().setZone(rule.timezone);
      const [hour, minute] = rule.localTime.split(':').map(Number);
      const scheduled = now.startOf('day').set({ hour, minute });
      const ageMinutes = now.diff(scheduled, 'minutes').minutes;
      if (!rule.weekdays.includes(now.weekday) || ageMinutes < 0 || ageMinutes > 15) continue;
      const key = `company-auto:${rule.id}:${scheduled.toISO()}`;
      const previous = await db.cooperativeInvoiceExecution.findUnique({ where: { idempotencyKey: key } });
      if (previous) continue;
      const execution = await db.cooperativeInvoiceExecution.create({
        data: { ruleId: rule.id, scheduledFor: scheduled.toJSDate(), idempotencyKey: key, status: 'PROCESSING', attempts: 1 },
      });
      try {
        if (!operationalToken) {
          const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: process.env.ADMIN_EMAIL ?? 'admin@example.local', password: process.env.ADMIN_PASSWORD ?? 'ChangeMe123!' } });
          if (login.statusCode !== 200) throw new Error('El scheduler no pudo autenticar su cuenta operativa');
          operationalToken = login.json().token as string;
        }
        const response = await app.inject({
          method: 'POST', url: `/api/v1/cooperatives/${rule.cooperativeId}/invoices`,
          headers: { authorization: `Bearer ${operationalToken}`, 'idempotency-key': key, 'x-confirm-production': 'true' },
          payload: {
            buyerMode: rule.buyerMode,
            buyerId: rule.memberId ?? rule.customerId ?? undefined,
            description: rule.description,
            subtotalCents: rule.amountCents,
            vatBps: rule.vatBps,
            environment: rule.environment,
          },
        });
        if (response.statusCode < 200 || response.statusCode >= 300) {
          const reason = response.json().message ?? `HTTP ${response.statusCode}`;
          await db.cooperativeInvoiceExecution.update({ where: { id: execution.id }, data: { status: 'FAILED', blockReason: reason } });
          if ((await notificationSettings()).notifyExecutionFailures) await notifyAlertByEmail({ cooperativeId: rule.cooperativeId, environment: rule.environment, deduplicationKey: `company-billing-execution:${execution.id}`, title: 'Falló una facturación programada de empresa', message: `No se pudo procesar la facturación programada de ${rule.cooperative.legalName}: ${reason}`, kind: 'INVOICE_NOT_PROCESSED', technicalDetail: { executionId: execution.id, reason } }, app.log);
          continue;
        }
        const invoice = response.json();
        await db.cooperativeInvoiceExecution.update({
          where: { id: execution.id },
          data: { invoiceId: invoice.id, status: invoice.status === 'AUTHORIZED' ? 'COMPLETED' : 'FAILED', blockReason: invoice.status === 'AUTHORIZED' ? null : `Factura ${invoice.status}` },
        });
      } catch (error) {
        const reason = error instanceof Error ? error.message : 'Error de programación';
        await db.cooperativeInvoiceExecution.update({ where: { id: execution.id }, data: { status: 'FAILED', blockReason: reason } });
        if ((await notificationSettings()).notifyExecutionFailures) await notifyAlertByEmail({ cooperativeId: rule.cooperativeId, environment: rule.environment, deduplicationKey: `company-billing-execution:${execution.id}`, title: 'Error en facturación programada de empresa', message: `La ejecución programada de ${rule.cooperative.legalName} falló: ${reason}`, kind: 'INVOICE_NOT_PROCESSED', technicalDetail: { executionId: execution.id, reason } }, app.log);
      }
    }
  } catch (error) {
    app.log.error({ err: error }, 'billing scheduler failed');
  } finally { running = false; }
}
