import { beforeAll, describe, expect, it } from 'vitest';
import Fastify from 'fastify';

let companyExpenseInput: any;
let companySupplierInput: any;
let retryDelayMs: (attempt: number) => number;
let balanceStatus: (totalCents: number, paidCents: number) => string;
let effectiveBalanceStatus: (status: 'OPEN' | 'PARTIAL' | 'PAID', dueAt: Date | null, now?: Date) => string;
let companyPaymentInput: any;
let companyTreasuryQuery: any;
let treasuryAccountInput: any;
let treasuryAccountUpdateInput: any;
let effectiveCompanyRole: (role: any) => string;
let permissionsForRole: (role: any) => string[];
let assertCompanyPermission: (role: any, permission: any) => void;
let companyInvoiceInput: any;
let companyInvoiceIdempotencyKey: (companyId: string, key: string) => string;

beforeAll(async () => {
  process.env.DATABASE_URL = 'postgresql://test:test@127.0.0.1:5432/test';
  process.env.JWT_SECRET = 'test-jwt-secret-with-at-least-32-characters';
  process.env.MASTER_ENCRYPTION_KEY = 'test-master-encryption-key-with-safe-length';
  ({ companyExpenseInput, companySupplierInput, retryDelayMs } = await import('../src/portal-sync.js'));
  ({ balanceStatus, effectiveBalanceStatus, companyPaymentInput, companyTreasuryQuery } = await import('../src/company-accounts.js'));
  ({ treasuryAccountInput, treasuryAccountUpdateInput } = await import('../src/company-treasury.js'));
  ({ effectiveCompanyRole, permissionsForRole, assertCompanyPermission } = await import('../src/company-permissions.js'));
  ({ companyInvoiceInput, companyInvoiceIdempotencyKey } = await import('../src/mobile.js'));
});

describe('company portal synchronization inputs', () => {
  it('accepts Ecuadorian cédula and RUC supplier identifiers', () => {
    expect(companySupplierInput.safeParse({ identification: '1720860889', legalName: 'Proveedor', active: true }).success).toBe(true);
    expect(companySupplierInput.safeParse({ identification: '1793216378001', legalName: 'Empresa proveedora', active: true }).success).toBe(true);
    expect(companySupplierInput.safeParse({ identification: '123', legalName: 'Inválido', active: true }).success).toBe(false);
  });

  it('requires traceability for expenses without an invoice', () => {
    const base = {
      documentType: 'NO_DOCUMENT' as const,
      issuedAt: '2026-08-17T12:00:00-05:00',
      description: 'Movilización local',
      subtotalCents: 1000,
      vatCents: 0,
      totalCents: 1000,
      paymentMethod: 'CASH' as const,
      paymentDate: '2026-08-17T12:00:00-05:00',
    };
    expect(companyExpenseInput.safeParse(base).success).toBe(false);
    expect(companyExpenseInput.safeParse({ ...base, reason: 'Proveedor informal', responsible: 'Contabilidad' }).success).toBe(true);
  });

  it('applies bounded exponential retry delays', () => {
    expect(retryDelayMs(1)).toBe(5_000);
    expect(retryDelayMs(2)).toBe(10_000);
    expect(retryDelayMs(20)).toBe(15 * 60_000);
  });

  it('calculates open, partial, paid and overdue account states', () => {
    expect(balanceStatus(10_000, 0)).toBe('OPEN');
    expect(balanceStatus(10_000, 2_500)).toBe('PARTIAL');
    expect(balanceStatus(10_000, 10_000)).toBe('PAID');
    expect(effectiveBalanceStatus('OPEN', new Date('2026-08-01T12:00:00-05:00'), new Date('2026-08-17T12:00:00-05:00'))).toBe('OVERDUE');
    expect(effectiveBalanceStatus('PAID', new Date('2026-08-01T12:00:00-05:00'), new Date('2026-08-17T12:00:00-05:00'))).toBe('PAID');
  });

  it('validates account payments before they reach the synchronization queue', () => {
    const base = { paidAt: '2026-08-17T12:00:00-05:00', method: 'BANK_TRANSFER' as const, reference: 'TRX-001' };
    expect(companyPaymentInput.safeParse({ ...base, amountCents: 1250 }).success).toBe(true);
    expect(companyPaymentInput.safeParse({ ...base, amountCents: 0 }).success).toBe(false);
    expect(companyPaymentInput.safeParse({ ...base, amountCents: -1 }).success).toBe(false);
    expect(companyPaymentInput.safeParse({ ...base, amountCents: 1250, reference: '' }).success).toBe(false);
  });

  it('validates company-scoped treasury filters', () => {
    expect(companyTreasuryQuery.safeParse({ year: '2026', month: '8', accountType: 'BANK', direction: 'OUTFLOW' }).success).toBe(true);
    expect(companyTreasuryQuery.safeParse({ year: '2019' }).success).toBe(false);
    expect(companyTreasuryQuery.safeParse({ year: '2026', accountType: 'OTHER' }).success).toBe(false);
  });

  it('accepts controlled cash/bank configuration without sensitive account numbers', () => {
    expect(treasuryAccountInput.safeParse({ name: 'Caja principal', accountType: 'CASH', active: true, isDefault: true, initialBalanceCents: 0 }).success).toBe(true);
    expect(treasuryAccountInput.safeParse({ name: 'Banco operativo', accountType: 'BANK', bankName: 'Banco demo', accountNumberMasked: '****1234', active: true, isDefault: true, initialBalanceCents: 10_000 }).success).toBe(true);
    expect(treasuryAccountInput.safeParse({ name: 'Banco inseguro', accountType: 'BANK', bankName: 'Banco demo', accountNumberMasked: '1234567890', active: true, isDefault: false, initialBalanceCents: 0 }).success).toBe(false);
    expect(treasuryAccountUpdateInput.safeParse({ name: 'Caja secundaria', accountType: 'CASH', active: false, isDefault: false }).success).toBe(true);
    expect(treasuryAccountUpdateInput.safeParse({ name: 'Caja inválida', accountType: 'CASH', active: false, isDefault: true }).success).toBe(false);
  });

  it('keeps legacy company accounts as administrators and enforces role boundaries', () => {
    expect(effectiveCompanyRole(null)).toBe('COMPANY_ADMIN');
    expect(permissionsForRole('COMPANY_ADMIN')).toContain('SALES_MANAGE');
    expect(permissionsForRole('SALES')).toContain('SALES_MANAGE');
    expect(permissionsForRole('SALES')).not.toContain('TREASURY_MANAGE');
    expect(permissionsForRole('READ_ONLY')).toContain('PROVIDERS_VIEW');
    expect(permissionsForRole('READ_ONLY')).not.toContain('PROVIDERS_MANAGE');
    for (const role of ['PURCHASES', 'TREASURY', 'ACCOUNTANT', 'READ_ONLY']) expect(permissionsForRole(role)).not.toContain('SALES_MANAGE');
    expect(() => assertCompanyPermission('TREASURY', 'TREASURY_MANAGE')).not.toThrow();
    expect(() => assertCompanyPermission('TREASURY', 'SALES_MANAGE')).toThrow(/rol empresarial/i);
  });

  it('validates the enterprise invoice bridge payload without supplier data', () => {
    const payload = { buyerMode: 'CUSTOMER', buyerId: 'cm12345678901234567890123', productId: 'cm12345678901234567890124' };
    expect(companyInvoiceInput.safeParse(payload).success).toBe(true);
    expect(companyInvoiceInput.safeParse({ buyerMode: 'CUSTOMER', buyerId: payload.buyerId }).success).toBe(false);
    expect(companyInvoiceInput.parse({ ...payload, supplierId: 'cm12345678901234567890124' })).not.toHaveProperty('supplierId');
  });

  it('namespaces invoice idempotency by company without exposing the client key', () => {
    const key = 'd1a680a2-77da-4838-a48f-0208cd0bbd37';
    const first = companyInvoiceIdempotencyKey('company-a', key);
    expect(first).toBe(companyInvoiceIdempotencyKey('company-a', key));
    expect(first).not.toBe(companyInvoiceIdempotencyKey('company-b', key));
    expect(first).not.toContain(key);
    expect(() => companyInvoiceIdempotencyKey('company-a', 'short')).toThrow();
  });

  it('registers the company suppliers GET endpoint under the public API prefix', async () => {
    const { registerMobileRoutes } = await import('../src/mobile.js');
    const app = Fastify();
    await app.register(async (api) => registerMobileRoutes(api), { prefix: '/api/v1' });
    await app.ready();
    const routes = app.printRoutes({ commonPrefix: false });
    expect(routes).toMatch(/\/api\/v1\/mobile\/company\/suppliers \(GET, HEAD(?:, POST)?\)/);
    expect(routes).toMatch(/\/api\/v1\/mobile\/company\/accounts \(GET, HEAD\)/);
    expect(routes).toMatch(/\/:id\/payments \(POST\)/);
    expect(routes).toMatch(/\/:id\/due-date \(PUT\)/);
    expect(routes).toMatch(/\/api\/v1\/mobile\/company\/treasury \(GET, HEAD\)/);
    expect(routes).toMatch(/\/accounts \(GET, HEAD, POST\)/);
    expect(routes).toMatch(/\/\:id \(PUT\)/);
    expect(routes).toMatch(/\/api\/v1\/mobile\/company\/access\/roles \(GET, HEAD\)/);
    expect(routes).toMatch(/\/api\/v1\/mobile\/company\/invoices \(GET, HEAD, POST\)/);
    expect(routes).toMatch(/\/\:userId \(PUT\)/);
    await app.close();
  }, 30_000);
});
