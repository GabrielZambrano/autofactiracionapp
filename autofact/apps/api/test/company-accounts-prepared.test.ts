import { beforeAll, describe, expect, it, vi } from 'vitest';

const salesFindMany = vi.fn(async () => []);
const purchasesFindMany = vi.fn(async () => []);
const portalExpensesFindMany = vi.fn(async () => []);

vi.mock('../src/lib.js', () => ({
  db: {
    cooperativeMemberInvoice: { findMany: salesFindMany },
    cooperativeExpense: { findMany: purchasesFindMany },
    companyExpenseRecord: { findMany: portalExpensesFindMany },
  },
}));

let preparedPortalExpenseAccount: typeof import('../src/company-accounts.js').preparedPortalExpenseAccount;
let reconcileCompanyAccounts: typeof import('../src/company-accounts.js').reconcileCompanyAccounts;

beforeAll(async () => {
  process.env.DATABASE_URL ||= 'postgresql://test:test@127.0.0.1:5432/test';
  process.env.JWT_SECRET ||= 'test-jwt-secret-with-at-least-32-characters';
  process.env.MASTER_ENCRYPTION_KEY ||= 'test-master-encryption-key';
  ({ preparedPortalExpenseAccount, reconcileCompanyAccounts } = await import('../src/company-accounts.js'));
});

describe('prepared company accounts', () => {
  const baseExpense = {
    id: 'expense-1',
    documentNumber: '001-001-000000001',
    description: 'Compra de oficina',
    issuedAt: new Date('2026-08-17T12:00:00Z'),
    totalCents: 12_345,
    responsible: null,
    paymentDate: null,
    dueAt: new Date('2026-09-17T12:00:00Z'),
  };

  it('prepares an open payable for a credit expense and preserves the tenant-scoped source link', () => {
    expect(preparedPortalExpenseAccount(
      { ...baseExpense, paymentMethod: 'CREDIT' },
      { identification: '1790012345001', legalName: 'Proveedor Uno' },
    )).toMatchObject({
      direction: 'PAYABLE',
      sourceType: 'PORTAL_EXPENSE',
      companyExpenseId: 'expense-1',
      counterpartyIdentification: '1790012345001',
      counterpartyName: 'Proveedor Uno',
      totalCents: 12_345,
      paymentMethod: 'CREDIT',
      dueAt: baseExpense.dueAt,
      origin: 'COMPANY_PORTAL',
    });
  });

  it('prepares an already-paid balance for an immediate expense', () => {
    expect(preparedPortalExpenseAccount({
      ...baseExpense,
      paymentMethod: 'BANK_TRANSFER',
      paymentDate: new Date('2026-08-17T13:00:00Z'),
    }, null)).toMatchObject({
      counterpartyName: 'Gasto interno',
      paidCents: 12_345,
      status: 'PAID',
      dueAt: null,
    });
  });

  it('deduplicates concurrent full reconciliations for the same company', async () => {
    await Promise.all([
      reconcileCompanyAccounts('company-1'),
      reconcileCompanyAccounts('company-1'),
      reconcileCompanyAccounts('company-1'),
    ]);
    expect(salesFindMany).toHaveBeenCalledTimes(1);
    expect(purchasesFindMany).toHaveBeenCalledTimes(1);
    expect(portalExpensesFindMany).toHaveBeenCalledTimes(1);
    expect(salesFindMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ cooperativeId: 'company-1' }) }));
  });
});
