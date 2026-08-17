import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { db } from './lib.js';
import type { CompanyPaymentMethod } from './company-payment-methods.js';

export const treasuryAccountTypeSchema = z.enum(['CASH', 'BANK']);

const maskedAccountSchema = z.string().trim().max(24).optional().or(z.literal('')).superRefine((value, ctx) => {
  if (!value) return;
  if (!/^[*xX•\s-]+\d{0,4}$/.test(value) || !/[*xX•]/.test(value)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Use solo un identificador enmascarado, por ejemplo ****1234',
    });
  }
});

const treasuryAccountFields = z.object({
  name: z.string().trim().min(2).max(100),
  accountType: treasuryAccountTypeSchema,
  bankName: z.string().trim().max(100).optional().or(z.literal('')),
  accountNumberMasked: maskedAccountSchema,
  active: z.boolean().default(true),
  isDefault: z.boolean().default(false),
  initialBalanceCents: z.number().int().min(0).max(100_000_000_000).default(0),
});

function validateTreasuryAccount(value: { accountType: 'CASH' | 'BANK'; bankName?: string; accountNumberMasked?: string; active: boolean; isDefault: boolean }, ctx: z.RefinementCtx) {
  if (value.accountType === 'BANK' && !value.bankName) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['bankName'], message: 'Indique el nombre de la institución bancaria' });
  }
  if (value.accountType === 'CASH' && (value.bankName || value.accountNumberMasked)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['bankName'], message: 'Una caja no debe contener datos bancarios' });
  }
  if (!value.active && value.isDefault) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['active'], message: 'Una cuenta predeterminada debe estar activa' });
  }
}

export const treasuryAccountInput = treasuryAccountFields.superRefine(validateTreasuryAccount);
export const treasuryAccountUpdateInput = treasuryAccountFields.omit({ initialBalanceCents: true }).superRefine(validateTreasuryAccount);

type TreasuryClient = Pick<Prisma.TransactionClient, 'companyTreasuryAccount'>;

export async function ensurePrimaryCashAccount(cooperativeId: string, client: TreasuryClient = db) {
  const current = await client.companyTreasuryAccount.findFirst({
    where: { cooperativeId, accountType: 'CASH', active: true, isDefault: true },
    orderBy: { createdAt: 'asc' },
  });
  if (current) return current;

  const named = await client.companyTreasuryAccount.findFirst({ where: { cooperativeId, name: 'Caja principal' } });
  if (named) {
    return client.companyTreasuryAccount.update({
      where: { id: named.id },
      data: { accountType: 'CASH', active: true, isDefault: true, bankName: null, accountNumberMasked: null },
    });
  }

  try {
    return await client.companyTreasuryAccount.create({
      data: {
        cooperativeId,
        name: 'Caja principal',
        accountType: 'CASH',
        active: true,
        isDefault: true,
        origin: 'AUTOFACT',
      },
    });
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error;
    return client.companyTreasuryAccount.findFirstOrThrow({
      where: { cooperativeId, accountType: 'CASH', active: true, isDefault: true },
    });
  }
}

function requiredType(method: Exclude<CompanyPaymentMethod, 'CREDIT'>) {
  return method === 'CASH' ? 'CASH' as const : 'BANK' as const;
}

export async function resolveTreasuryAccount(args: {
  cooperativeId: string;
  method: Exclude<CompanyPaymentMethod, 'CREDIT'>;
  requestedId?: string;
  client?: TreasuryClient;
}) {
  const client = args.client ?? db;
  const accountType = requiredType(args.method);
  if (accountType === 'CASH') await ensurePrimaryCashAccount(args.cooperativeId, client);

  const account = args.requestedId
    ? await client.companyTreasuryAccount.findFirst({
        where: { id: args.requestedId, cooperativeId: args.cooperativeId, accountType, active: true },
      })
    : await client.companyTreasuryAccount.findFirst({
        where: { cooperativeId: args.cooperativeId, accountType, active: true, isDefault: true },
        orderBy: { createdAt: 'asc' },
      });

  if (!account) {
    const message = accountType === 'BANK'
      ? 'Configure y seleccione una cuenta bancaria activa para este método de pago'
      : 'No se encontró una caja activa para el movimiento';
    throw Object.assign(new Error(message), { statusCode: 400 });
  }
  return account;
}

export async function setSingleDefaultAccount(client: TreasuryClient, cooperativeId: string, accountType: 'CASH' | 'BANK', accountId: string) {
  await client.companyTreasuryAccount.updateMany({
    where: { cooperativeId, accountType, id: { not: accountId } },
    data: { isDefault: false },
  });
  return client.companyTreasuryAccount.update({ where: { id: accountId }, data: { isDefault: true, active: true } });
}
