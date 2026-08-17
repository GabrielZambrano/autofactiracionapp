import { describe, expect, it } from 'vitest';
process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/test';
process.env.JWT_SECRET = '12345678901234567890123456789012';
process.env.MASTER_ENCRYPTION_KEY = 'base64:MTIzNDU2Nzg5MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTI=';
describe('dominio', () => {
  it('valida estructura básica del RUC', async () => { const { validEcuadorRuc } = await import('../src/lib.js'); expect(validEcuadorRuc('1790012345001')).toBe(true); expect(validEcuadorRuc('999')).toBe(false); });
  it('escapa valores XML', async () => { const { BasicXmlGenerator } = await import('../src/sri.js'); const xml = await new BasicXmlGenerator().generate({ ruc:'1790012345001', buyerRuc:'1790012345001', buyerName:'A & B', establishment:'001', emissionPoint:'001', sequence:1, description:'X < Y', subtotalCents:500, vatCents:0 }); expect(xml).toContain('A &amp; B'); expect(xml).toContain('X &lt; Y'); });
});
