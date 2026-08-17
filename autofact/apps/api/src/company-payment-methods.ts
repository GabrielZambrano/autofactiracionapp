import { z } from 'zod';

export const companyPaymentMethods = ['CASH', 'BANK_TRANSFER', 'CARD', 'CHECK', 'CREDIT'] as const;
export const settlementPaymentMethods = ['CASH', 'BANK_TRANSFER', 'CARD', 'CHECK'] as const;
export const companyPaymentMethodSchema = z.enum(companyPaymentMethods);
export const settlementPaymentMethodSchema = z.enum(settlementPaymentMethods);

export type CompanyPaymentMethod = z.infer<typeof companyPaymentMethodSchema>;
export type SettlementPaymentMethod = z.infer<typeof settlementPaymentMethodSchema>;

export function treasuryAccountType(method: SettlementPaymentMethod) {
  return method === 'CASH' ? 'CASH' as const : 'BANK' as const;
}

export function paymentMethodRequiresReference(method: CompanyPaymentMethod) {
  return method === 'BANK_TRANSFER' || method === 'CARD' || method === 'CHECK';
}
