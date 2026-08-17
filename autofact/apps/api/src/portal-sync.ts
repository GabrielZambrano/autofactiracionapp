import crypto from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import { z } from 'zod';
import { audit, db } from './lib.js';
import { companyPaymentMethodSchema, paymentMethodRequiresReference } from './company-payment-methods.js';
import { reconcileCompanyAccounts } from './company-accounts.js';

export const companySupplierInput = z.object({
  identification: z.string().trim().regex(/^(?:\d{10}|\d{13})$/),
  legalName: z.string().trim().min(2).max(200),
  email: z.string().trim().email().optional().or(z.literal('')),
  address: z.string().trim().max(300).optional().or(z.literal('')),
  phone: z.string().trim().max(30).optional().or(z.literal('')),
  active: z.boolean().default(true),
});

const evidenceInput = z.object({
  fileName: z.string().trim().min(1).max(160),
  mimeType: z.enum(['application/pdf', 'image/jpeg', 'image/png']),
  base64: z.string().max(7_000_000),
}).optional();

export const companyExpenseInput = z.object({
  supplierId: z.string().cuid().optional(),
  documentType: z.enum(['INVOICE', 'OTHER_VALID_DOCUMENT', 'NO_DOCUMENT']),
  documentNumber: z.string().trim().max(60).optional().or(z.literal('')),
  accessKey: z.string().trim().regex(/^\d{49}$/).optional().or(z.literal('')),
  issuedAt: z.string().datetime({ offset: true }),
  description: z.string().trim().min(2).max(500),
  subtotalCents: z.number().int().nonnegative(),
  vatCents: z.number().int().nonnegative(),
  totalCents: z.number().int().positive(),
  paymentMethod: companyPaymentMethodSchema,
  treasuryAccountId: z.string().cuid().optional(),
  paymentReference: z.string().trim().max(120).optional().or(z.literal('')),
  paymentDate: z.string().datetime({ offset: true }).optional(),
  dueAt: z.string().datetime({ offset: true }).optional(),
  reason: z.string().trim().max(500).optional().or(z.literal('')),
  responsible: z.string().trim().max(160).optional().or(z.literal('')),
  evidence: evidenceInput,
}).superRefine((value, ctx) => {
  if (value.totalCents !== value.subtotalCents + value.vatCents) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['totalCents'], message: 'El total debe ser igual al subtotal más el IVA' });
  }
  if (value.documentType === 'INVOICE' && !value.documentNumber) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['documentNumber'], message: 'La factura requiere número de comprobante' });
  }
  if (value.documentType !== 'NO_DOCUMENT' && !value.supplierId) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['supplierId'], message: 'Seleccione el proveedor' });
  }
  if (value.documentType !== 'INVOICE') {
    if (!value.reason || value.reason.length < 3) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['reason'], message: 'Indique el motivo del gasto' });
    if (!value.responsible || value.responsible.length < 2) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['responsible'], message: 'Indique el responsable' });
  }
  if (value.paymentMethod === 'CREDIT' && !value.dueAt) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['dueAt'], message: 'El pago a crédito requiere fecha de vencimiento' });
  }
  if (value.paymentMethod !== 'CREDIT' && !value.paymentDate) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['paymentDate'], message: 'Indique la fecha del pago' });
  }
  if (paymentMethodRequiresReference(value.paymentMethod) && !value.paymentReference) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['paymentReference'], message: 'Este método de pago requiere referencia' });
  }
});

export function decodeEvidence(evidence: z.infer<typeof evidenceInput>) {
  if (!evidence) return null;
  const bytes = Buffer.from(evidence.base64, 'base64');
  if (!bytes.length || bytes.length > 5_000_000) throw Object.assign(new Error('La evidencia debe pesar máximo 5 MB'), { statusCode: 400 });
  return {
    evidence: bytes,
    evidenceName: evidence.fileName,
    evidenceMime: evidence.mimeType,
    evidenceSha256: crypto.createHash('sha256').update(bytes).digest('hex'),
  };
}

export function retryDelayMs(attempt: number) {
  return Math.min(15 * 60_000, 5_000 * 2 ** Math.max(0, attempt - 1));
}

async function reconcileExpenseLinks(cooperativeId?: string) {
  const pending = await db.companyExpenseRecord.findMany({
    where: { ...(cooperativeId ? { cooperativeId } : {}), documentType: 'INVOICE', cooperativeExpenseId: null, accessKey: { not: null } },
    select: { id: true, cooperativeId: true, accessKey: true },
    take: 100,
  });
  for (const item of pending) {
    const canonical = await db.cooperativeExpense.findFirst({ where: { cooperativeId: item.cooperativeId, accessKey: item.accessKey! }, select: { id: true } });
    if (canonical) await db.companyExpenseRecord.update({ where: { id: item.id }, data: { cooperativeExpenseId: canonical.id } });
  }
}

async function applyOperation(operation: { cooperativeId: string; entityType: 'PROVIDER' | 'EXPENSE' | 'SALE' | 'ACCOUNT' | 'PAYMENT' | 'TREASURY' | 'TREASURY_ACCOUNT'; entityId: string }) {
  if (operation.entityType === 'PROVIDER') {
    const supplier = await db.companySupplier.findFirstOrThrow({ where: { id: operation.entityId, cooperativeId: operation.cooperativeId } });
    await db.companySupplier.update({ where: { id: supplier.id }, data: { syncState: 'SYNCED', syncError: null, syncedAt: new Date() } });
    return { providerId: supplier.id, sharedId: supplier.sharedId };
  }
  if (operation.entityType === 'EXPENSE') {
    const expense = await db.companyExpenseRecord.findFirstOrThrow({ where: { id: operation.entityId, cooperativeId: operation.cooperativeId } });
    await reconcileExpenseLinks(operation.cooperativeId);
    await db.companyExpenseRecord.update({ where: { id: expense.id }, data: { syncState: 'SYNCED', syncError: null, syncedAt: new Date() } });
    return { expenseId: expense.id, sharedId: expense.sharedId };
  }
  if (operation.entityType === 'ACCOUNT') {
    const account = await db.companyAccountEntry.findFirstOrThrow({ where: { id: operation.entityId, cooperativeId: operation.cooperativeId } });
    return { accountEntryId: account.id, sharedId: account.sharedId, status: account.status };
  }
  if (operation.entityType === 'PAYMENT') {
    const payment = await db.companyAccountPayment.findFirstOrThrow({ where: { id: operation.entityId, cooperativeId: operation.cooperativeId } });
    await db.companyAccountPayment.update({ where: { id: payment.id }, data: { syncState: 'SYNCED', syncError: null, syncedAt: new Date() } });
    return { paymentId: payment.id, sharedId: payment.sharedId };
  }
  if (operation.entityType === 'TREASURY') {
    const movement = await db.companyTreasuryMovement.findFirstOrThrow({ where: { id: operation.entityId, cooperativeId: operation.cooperativeId } });
    await db.companyTreasuryMovement.update({ where: { id: movement.id }, data: { syncState: 'SYNCED', syncError: null, syncedAt: new Date() } });
    return { treasuryMovementId: movement.id, sharedId: movement.sharedId };
  }
  if (operation.entityType === 'TREASURY_ACCOUNT') {
    const account = await db.companyTreasuryAccount.findFirstOrThrow({ where: { id: operation.entityId, cooperativeId: operation.cooperativeId } });
    await db.companyTreasuryAccount.update({ where: { id: account.id }, data: { syncState: 'SYNCED', syncError: null, syncedAt: new Date() } });
    return { treasuryAccountId: account.id, sharedId: account.sharedId };
  }
  const invoice = await db.cooperativeMemberInvoice.findFirstOrThrow({ where: { id: operation.entityId, cooperativeId: operation.cooperativeId } });
  return { invoiceId: invoice.id, status: invoice.status };
}

export async function processPortalSyncBatch(logger?: FastifyBaseLogger, batchSize = 20) {
  await reconcileExpenseLinks();
  const now = new Date();
  await db.portalSyncOperation.updateMany({
    where: { state: 'PROCESSING', lockedAt: { lt: new Date(now.getTime() - 5 * 60_000) } },
    data: { state: 'ERROR', lockedAt: null, nextAttemptAt: now, lastError: 'La ejecución anterior fue interrumpida y se reintentará.' },
  });
  const candidates = (await db.portalSyncOperation.findMany({
    where: { state: { in: ['PENDING', 'ERROR'] }, nextAttemptAt: { lte: now } },
    orderBy: { createdAt: 'asc' },
    take: Math.max(batchSize * 3, batchSize),
  })).filter((item) => item.attempts < item.maxAttempts).slice(0, batchSize);

  let processed = 0;
  for (const candidate of candidates) {
    const locked = await db.portalSyncOperation.updateMany({
      where: { id: candidate.id, state: { in: ['PENDING', 'ERROR'] }, attempts: candidate.attempts },
      data: { state: 'PROCESSING', lockedAt: new Date(), lastError: null },
    });
    if (!locked.count) continue;
    const attempt = candidate.attempts + 1;
    try {
      const result = await applyOperation(candidate);
      await db.portalSyncOperation.update({
        where: { id: candidate.id },
        data: { state: 'SYNCED', attempts: attempt, processedAt: new Date(), lockedAt: null, result: result as never },
      });
      await audit(undefined, 'PORTAL_SYNC_COMPLETED', 'PortalSyncOperation', candidate.id, { attempt, entityType: candidate.entityType, entityId: candidate.entityId });
      processed += 1;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const exhausted = attempt >= candidate.maxAttempts;
      await db.portalSyncOperation.update({
        where: { id: candidate.id },
        data: { state: 'ERROR', attempts: attempt, lockedAt: null, lastError: message, nextAttemptAt: new Date(Date.now() + retryDelayMs(attempt)), processedAt: exhausted ? new Date() : null },
      });
      if (candidate.entityType === 'PROVIDER') await db.companySupplier.updateMany({ where: { id: candidate.entityId }, data: { syncState: 'ERROR', syncError: message } });
      if (candidate.entityType === 'EXPENSE') await db.companyExpenseRecord.updateMany({ where: { id: candidate.entityId }, data: { syncState: 'ERROR', syncError: message } });
      if (candidate.entityType === 'PAYMENT') await db.companyAccountPayment.updateMany({ where: { id: candidate.entityId }, data: { syncState: 'ERROR', syncError: message } });
      if (candidate.entityType === 'TREASURY') await db.companyTreasuryMovement.updateMany({ where: { id: candidate.entityId }, data: { syncState: 'ERROR', syncError: message } });
      if (candidate.entityType === 'TREASURY_ACCOUNT') await db.companyTreasuryAccount.updateMany({ where: { id: candidate.entityId }, data: { syncState: 'ERROR', syncError: message } });
      logger?.error({ err: error, syncOperationId: candidate.id, attempt }, 'company portal synchronization failed');
    }
  }
  return { selected: candidates.length, processed };
}

export function startPortalSyncWorker(logger: FastifyBaseLogger) {
  let nextAccountsReconciliationAt = Date.now() + 5 * 60_000;
  let accountsReconciliation: Promise<void> | undefined;
  const reconcileAccountsInBackground = () => {
    if (accountsReconciliation || Date.now() < nextAccountsReconciliationAt) return;
    nextAccountsReconciliationAt = Date.now() + 5 * 60_000;
    accountsReconciliation = (async () => {
      const startedAt = Date.now();
      const assignments = await db.cooperativeAssignment.findMany({
        where: { user: { active: true, email: { endsWith: '@company.local' } } },
        select: { cooperativeId: true },
        distinct: ['cooperativeId'],
      });
      const cooperativeIds = new Set(assignments.map((item) => item.cooperativeId));
      for (const cooperativeId of cooperativeIds) await reconcileCompanyAccounts(cooperativeId);
      logger.info({ cooperativeCount: cooperativeIds.size, durationMs: Date.now() - startedAt }, 'Company accounts background reconciliation completed');
    })().catch((error) => {
      logger.error({ err: error }, 'Company accounts background reconciliation failed');
    }).finally(() => {
      accountsReconciliation = undefined;
    });
  };
  const run = async () => {
    try { await processPortalSyncBatch(logger); }
    catch (error) { logger.error({ err: error }, 'company portal synchronization worker failed'); }
    reconcileAccountsInBackground();
  };
  void run();
  return setInterval(() => void run(), 10_000);
}
