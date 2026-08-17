import { beforeAll, describe, expect, it } from 'vitest';
import type { ZodTypeAny } from 'zod';

let companyTreasuryQuery: ZodTypeAny;

beforeAll(async () => {
  process.env.DATABASE_URL ||= 'postgresql://test:test@127.0.0.1:5432/test';
  process.env.JWT_SECRET ||= 'test-jwt-secret-with-at-least-32-characters';
  process.env.MASTER_ENCRYPTION_KEY ||= 'test-master-encryption-key';
  ({ companyTreasuryQuery } = await import('../src/company-accounts.js'));
});

describe('company treasury query', () => {
  it('uses the current year when the portal omits filters', () => {
    expect(companyTreasuryQuery.parse({}).year).toBe(new Date().getFullYear());
  });

  it('coerces explicit query-string filters', () => {
    expect(companyTreasuryQuery.parse({ year: '2025', month: '8' })).toMatchObject({ year: 2025, month: 8 });
  });
});
