import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { db } from './lib.js';
import { paymentMethodRequiresReference, settlementPaymentMethodSchema, type CompanyPaymentMethod } from './company-payment-methods.js';
import { resolveTreasuryAccount } from './company-treasury.js';

export const companyAccountQuery = z.object({
  direction: z.enum(['RECEIVABLE', 'PAYABLE']),
  status: z.enum(['OPEN', 'PARTIAL', 'PAID', 'OVERDUE']).optional(),
  search: z.string().trim().max(100).optional(),
  year: z.coerce.number().int().min(2020).max(2100).default(new Date().getFullYear()),
  month: z.coerce.number().int().min(1).max(12).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(100),
});

export const companyTreasuryQuery = z.object({
  accountType: z.enum(['CASH', 'BANK']).optional(),
  direction: z.enum(['INFLOW', 'OUTFLOW']).optional(),
  search: z.string().trim().max(100).optional(),
  year: z.coerce.number().int().min(2020).max(2100).default(new Date().getFullYear()),
  month: z.coerce.number().int().min(1).max(12).optional(),
});

export const companyPaymentInput = z.object({
  amountCents: z.number().int().positive(),
  paidAt: z.string().datetime({ offset: true }),
  method: settlementPaymentMethodSchema,
  treasuryAccountId: z.string().cuid().optional(),
  reference: z.string().trim().max(120).optional().or(z.literal('')),
  note: z.string().trim().max(300).optional().or(z.literal('')),
}).superRefine((value, ctx) => {
  if (paymentMethodRequiresReference(value.method) && !value.reference) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['reference'], message: 'Este método requiere referencia' });
  }
});

export function balanceStatus(totalCents: number, paidCents: number) {
  if (paidCents <= 0) return 'OPEN' as const;
  if (paidCents >= totalCents) return 'PAID' as const;
  return 'PARTIAL' as const;
}

export function effectiveBalanceStatus(status: 'OPEN' | 'PARTIAL' | 'PAID', dueAt: Date | null, now = new Date()) {
  return status !== 'PAID' && dueAt && dueAt.getTime() < now.getTime() ? 'OVERDUE' as const : status;
}

export function effectiveBalanceStatusWhere(status: 'OPEN' | 'PARTIAL' | 'PAID' | 'OVERDUE' | undefined, now = new Date()): Prisma.CompanyAccountEntryWhereInput {
  if (status === 'OVERDUE') return { status: { not: 'PAID' }, dueAt: { lt: now } };
  if (status === 'OPEN' || status === 'PARTIAL') return { status, OR: [{ dueAt: null }, { dueAt: { gte: now } }] };
  if (status === 'PAID') return { status };
  return {};
}

function invoiceNumber(item: { establishment: string; emissionPoint: string; sequence: number }) {
  return `${item.establishment}-${item.emissionPoint}-${String(item.sequence).padStart(9, '0')}`;
}

async function normalizeEntryPayment(entry: { id: string; totalCents: number; paidCents: number; status: 'OPEN' | 'PARTIAL' | 'PAID' }) {
  const paidCents = Math.min(entry.paidCents, entry.totalCents);
  const status = balanceStatus(entry.totalCents, paidCents);
  if (paidCents !== entry.paidCents || status !== entry.status) {
    await db.companyAccountEntry.update({ where: { id: entry.id }, data: { paidCents, status } });
  }
}

const immediateMethods = new Set<CompanyPaymentMethod>(['CASH', 'BANK_TRANSFER', 'CARD', 'CHECK']);

function expenseSettlementFields(item: { paymentMethod: string; paymentDate: Date | null; dueAt: Date | null; totalCents: number }) {
  const immediate = immediateMethods.has(item.paymentMethod as CompanyPaymentMethod);
  return {
    paymentMethod: item.paymentMethod,
    dueAt: item.paymentMethod === 'CREDIT' ? item.dueAt : null,
    ...(immediate ? { paidCents: item.totalCents, status: 'PAID' as const } : {}),
  };
}

export function preparedPortalExpenseAccount(item: {
  id: string;
  documentNumber: string | null;
  description: string;
  issuedAt: Date;
  totalCents: number;
  responsible: string | null;
  paymentMethod: string;
  paymentDate: Date | null;
  dueAt: Date | null;
}, supplier?: { identification: string; legalName: string } | null) {
  return {
    direction: 'PAYABLE' as const,
    sourceType: 'PORTAL_EXPENSE' as const,
    companyExpenseId: item.id,
    counterpartyIdentification: supplier?.identification,
    counterpartyName: supplier?.legalName || item.responsible || 'Gasto interno',
    documentNumber: item.documentNumber || 'Sin comprobante',
    description: item.description,
    issuedAt: item.issuedAt,
    totalCents: item.totalCents,
    origin: 'COMPANY_PORTAL' as const,
    ...expenseSettlementFields(item),
  };
}

const reconciliationState = new Map<string, Promise<void>>();

async function performCompanyAccountsReconciliation(cooperativeId: string) {
  const [sales, purchases, portalExpenses] = await Promise.all([
    db.cooperativeMemberInvoice.findMany({
      where: { cooperativeId, environment: 'PRODUCTION', status: 'AUTHORIZED' },
      select: { id: true, buyerRuc: true, buyerName: true, description: true, establishment: true, emissionPoint: true, sequence: true, totalCents: true, authorizedAt: true, createdAt: true },
    }),
    db.cooperativeExpense.findMany({
      where: { cooperativeId },
      select: { id: true, issuerRuc: true, issuerName: true, documentNumber: true, description: true, issuedAt: true, totalCents: true, portalRecord: { select: { id: true, paymentMethod: true, paymentDate: true, dueAt: true, totalCents: true } } },
    }),
    db.companyExpenseRecord.findMany({
      where: { cooperativeId, cooperativeExpenseId: null },
      select: { id: true, documentNumber: true, description: true, issuedAt: true, totalCents: true, responsible: true, paymentMethod: true, paymentDate: true, dueAt: true, supplier: { select: { identification: true, legalName: true } } },
    }),
  ]);

  for (const item of sales) {
    const entry = await db.companyAccountEntry.upsert({
      where: { cooperativeInvoiceId: item.id },
      create: {
        cooperativeId, direction: 'RECEIVABLE', sourceType: 'AUTOFACT_SALE', cooperativeInvoiceId: item.id,
        counterpartyIdentification: item.buyerRuc, counterpartyName: item.buyerName || 'Cliente', documentNumber: invoiceNumber(item),
        description: item.description, issuedAt: item.authorizedAt || item.createdAt, totalCents: item.totalCents, origin: 'AUTOFACT',
      },
      update: { counterpartyIdentification: item.buyerRuc, counterpartyName: item.buyerName || 'Cliente', documentNumber: invoiceNumber(item), description: item.description, issuedAt: item.authorizedAt || item.createdAt, totalCents: item.totalCents },
    });
    await normalizeEntryPayment(entry);
  }

  for (const item of purchases) {
    const linkedPortalId = item.portalRecord?.id;
    const linked = await db.companyAccountEntry.findFirst({ where: { cooperativeId, OR: [{ cooperativeExpenseId: item.id }, ...(linkedPortalId ? [{ companyExpenseId: linkedPortalId }] : [])] } });
    const data = {
      direction: 'PAYABLE' as const, sourceType: 'AUTOFACT_PURCHASE' as const, cooperativeExpenseId: item.id,
      ...(linkedPortalId ? { companyExpenseId: linkedPortalId } : {}), counterpartyIdentification: item.issuerRuc,
      counterpartyName: item.issuerName, documentNumber: item.documentNumber, description: item.description,
      issuedAt: item.issuedAt, totalCents: item.totalCents, origin: 'AUTOFACT' as const,
      ...(item.portalRecord ? expenseSettlementFields(item.portalRecord) : {}),
    };
    const entry = linked
      ? await db.companyAccountEntry.update({ where: { id: linked.id }, data })
      : await db.companyAccountEntry.create({ data: { cooperativeId, ...data } });
    await normalizeEntryPayment(entry);
  }

  for (const item of portalExpenses) {
    const data = preparedPortalExpenseAccount(item, item.supplier);
    const entry = await db.companyAccountEntry.upsert({
      where: { companyExpenseId: item.id },
      create: {
        cooperativeId, ...data,
      },
      update: {
        ...data,
      },
    });
    await normalizeEntryPayment(entry);
  }
}

export async function reconcileCompanyAccounts(cooperativeId: string) {
  const current = reconciliationState.get(cooperativeId);
  if (current) return current;
  const inFlight = performCompanyAccountsReconciliation(cooperativeId);
  reconciliationState.set(cooperativeId, inFlight);
  try {
    await inFlight;
  } finally {
    if (reconciliationState.get(cooperativeId) === inFlight) reconciliationState.delete(cooperativeId);
  }
}

export async function recordCompanyPayment(args: {
  cooperativeId: string;
  accountEntryId: string;
  idempotencyKey: string;
  input: z.infer<typeof companyPaymentInput>;
}) {
  return db.$transaction(async (tx) => {
    const previous = await tx.companyAccountPayment.findUnique({ where: { idempotencyKey: args.idempotencyKey } });
    if (previous) {
      if (previous.cooperativeId !== args.cooperativeId || previous.accountEntryId !== args.accountEntryId) {
        throw Object.assign(new Error('La clave de idempotencia ya fue utilizada'), { statusCode: 409 });
      }
      return previous;
    }
    const account = await tx.companyAccountEntry.findFirstOrThrow({ where: { id: args.accountEntryId, cooperativeId: args.cooperativeId } });
    const treasuryAccount = await resolveTreasuryAccount({ cooperativeId: args.cooperativeId, method: args.input.method, requestedId: args.input.treasuryAccountId, client: tx });
    const outstandingCents = account.totalCents - account.paidCents;
    if (args.input.amountCents > outstandingCents) throw Object.assign(new Error('El pago supera el saldo pendiente'), { statusCode: 409 });
    const payment = await tx.companyAccountPayment.create({ data: {
      cooperativeId: args.cooperativeId, accountEntryId: account.id, idempotencyKey: args.idempotencyKey,
      amountCents: args.input.amountCents, paidAt: new Date(args.input.paidAt), method: args.input.method,
      reference: args.input.reference || null, note: args.input.note || null,
    } });
    const movement = await tx.companyTreasuryMovement.create({ data: {
      cooperativeId: args.cooperativeId,
      treasuryAccountId: treasuryAccount.id,
      accountPaymentId: payment.id,
      idempotencyKey: `treasury:${args.idempotencyKey}`,
      accountType: treasuryAccount.accountType,
      direction: account.direction === 'RECEIVABLE' ? 'INFLOW' : 'OUTFLOW',
      paymentMethod: args.input.method,
      amountCents: payment.amountCents,
      movementAt: payment.paidAt,
      reference: payment.reference,
      description: `${account.direction === 'RECEIVABLE' ? 'Cobro' : 'Pago'} ${account.documentNumber}`,
    } });
    const paidCents = account.paidCents + payment.amountCents;
    await tx.companyAccountEntry.update({ where: { id: account.id }, data: { paidCents, status: balanceStatus(account.totalCents, paidCents) } });
    await tx.portalSyncOperation.create({ data: {
      cooperativeId: args.cooperativeId, sharedId: payment.sharedId, idempotencyKey: `sync:${args.idempotencyKey}`,
      origin: 'COMPANY_PORTAL', entityType: 'PAYMENT', entityId: payment.id, action: 'REGISTER',
      payload: { accountEntryId: account.id, amountCents: payment.amountCents, direction: account.direction },
    } });
    await tx.portalSyncOperation.create({ data: {
      cooperativeId: args.cooperativeId, sharedId: movement.sharedId, idempotencyKey: `sync:treasury:${args.idempotencyKey}`,
      origin: 'COMPANY_PORTAL', entityType: 'TREASURY', entityId: movement.id, action: 'REGISTER',
      payload: { accountEntryId: account.id, treasuryAccountId: treasuryAccount.id, amountCents: movement.amountCents, direction: movement.direction, accountType: movement.accountType },
    } });
    return payment;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}
