import { beforeAll, describe, expect, it } from 'vitest';
import type { ZodTypeAny } from 'zod';

let companyAccountQuery: ZodTypeAny;
let companyTreasuryQuery: ZodTypeAny;
let effectiveBalanceStatusWhere: typeof import('../src/company-accounts.js').effectiveBalanceStatusWhere;

beforeAll(async () => {
  process.env.DATABASE_URL ||= 'postgresql://test:test@127.0.0.1:5432/test';
  process.env.JWT_SECRET ||= 'test-jwt-secret-with-at-least-32-characters';
  process.env.MASTER_ENCRYPTION_KEY ||= 'test-master-encryption-key';
  ({ companyAccountQuery, companyTreasuryQuery, effectiveBalanceStatusWhere } = await import('../src/company-accounts.js'));
});

describe('company account query', () => {
  it('paginates account rows without limiting the aggregate total', () => {
    expect(companyAccountQuery.parse({ direction: 'PAYABLE' })).toMatchObject({ year: new Date().getFullYear(), page: 1, pageSize: 100 });
    expect(companyAccountQuery.parse({ direction: 'PAYABLE', page: '3', pageSize: '50' })).toMatchObject({ page: 3, pageSize: 50 });
  });

  it('rejects oversized account pages', () => {
    expect(() => companyAccountQuery.parse({ direction: 'PAYABLE', pageSize: '101' })).toThrow();
  });

  it('keeps overdue rows out of open and partial filters', () => {
    const now = new Date('2026-08-17T12:00:00Z');
    expect(effectiveBalanceStatusWhere('OVERDUE', now)).toEqual({ status: { not: 'PAID' }, dueAt: { lt: now } });
    expect(effectiveBalanceStatusWhere('OPEN', now)).toEqual({ status: 'OPEN', OR: [{ dueAt: null }, { dueAt: { gte: now } }] });
  });
});

describe('company treasury query', () => {
  it('uses the current year when the portal omits filters', () => {
    expect(companyTreasuryQuery.parse({}).year).toBe(new Date().getFullYear());
  });

  it('coerces explicit query-string filters', () => {
    expect(companyTreasuryQuery.parse({ year: '2025', month: '8' })).toMatchObject({ year: 2025, month: 8 });
  });
});
