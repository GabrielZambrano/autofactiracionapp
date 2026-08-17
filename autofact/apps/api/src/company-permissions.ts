import type { CompanyPortalRole } from '@prisma/client';

export const companyPermissions = [
  'PROVIDERS_VIEW', 'PROVIDERS_MANAGE',
  'EXPENSES_VIEW', 'EXPENSES_MANAGE',
  'ACCOUNTS_VIEW', 'ACCOUNTS_MANAGE',
  'TREASURY_VIEW', 'TREASURY_MANAGE',
  'SALES_VIEW', 'SALES_MANAGE',
  'SETTINGS_MANAGE',
] as const;

export type CompanyPermission = typeof companyPermissions[number];

const all = new Set<CompanyPermission>(companyPermissions);

export const rolePermissions: Record<CompanyPortalRole, ReadonlySet<CompanyPermission>> = {
  COMPANY_ADMIN: all,
  SALES: new Set(['SALES_VIEW', 'SALES_MANAGE', 'ACCOUNTS_VIEW']),
  PURCHASES: new Set(['PROVIDERS_VIEW', 'PROVIDERS_MANAGE', 'EXPENSES_VIEW', 'EXPENSES_MANAGE', 'ACCOUNTS_VIEW']),
  TREASURY: new Set(['ACCOUNTS_VIEW', 'ACCOUNTS_MANAGE', 'TREASURY_VIEW', 'TREASURY_MANAGE']),
  ACCOUNTANT: new Set(['PROVIDERS_VIEW', 'PROVIDERS_MANAGE', 'EXPENSES_VIEW', 'EXPENSES_MANAGE', 'ACCOUNTS_VIEW', 'ACCOUNTS_MANAGE', 'TREASURY_VIEW', 'SALES_VIEW']),
  READ_ONLY: new Set(['PROVIDERS_VIEW', 'EXPENSES_VIEW', 'ACCOUNTS_VIEW', 'TREASURY_VIEW', 'SALES_VIEW']),
};

export function effectiveCompanyRole(role: CompanyPortalRole | null | undefined): CompanyPortalRole {
  return role ?? 'COMPANY_ADMIN';
}

export function permissionsForRole(role: CompanyPortalRole | null | undefined) {
  return [...rolePermissions[effectiveCompanyRole(role)]];
}

export function assertCompanyPermission(role: CompanyPortalRole | null | undefined, permission: CompanyPermission) {
  if (!rolePermissions[effectiveCompanyRole(role)].has(permission)) {
    throw Object.assign(new Error('Su rol empresarial no permite esta operación'), { statusCode: 403 });
  }
}
