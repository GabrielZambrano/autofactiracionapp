import fs from 'node:fs/promises';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import { extractProviderInvoiceCatalog, normalizeCatalogText } from '../src/provider-catalog.js';

const providerRuc = process.argv.find((value) => value.startsWith('--ruc='))?.slice(6) ?? '1793216378001';
const apply = process.argv.includes('--apply');
const productionApply = process.argv.includes('--production');
const confirmedProductionRuc = process.argv.find((value) => value.startsWith('--confirm-production-ruc='))?.slice(25);
const databaseUrl = new URL(process.env.DATABASE_URL ?? '');
const localDatabase = ['localhost', '127.0.0.1', '::1'].includes(databaseUrl.hostname);
if (apply && productionApply && (process.env.ALLOW_PRODUCTION_CATALOG_IMPORT !== 'true' || confirmedProductionRuc !== providerRuc)) {
  throw new Error('Aplicación en producción bloqueada: requiere ALLOW_PRODUCTION_CATALOG_IMPORT=true y --confirm-production-ruc igual al --ruc objetivo.');
}
if (apply && !productionApply && (!localDatabase || process.env.ALLOW_LOCAL_CATALOG_IMPORT !== 'true')) {
  throw new Error('Aplicación local bloqueada: requiere una base local y ALLOW_LOCAL_CATALOG_IMPORT=true.');
}

const db = new PrismaClient();
try {
  const company = await db.cooperative.findUniqueOrThrow({ where: { ruc: providerRuc }, select: { id: true, ruc: true, legalName: true } });
  const invoices = await db.cooperativeMemberInvoice.findMany({
    where: { cooperativeId: company.id, environment: 'PRODUCTION', status: 'AUTHORIZED' },
    orderBy: [{ authorizedAt: 'desc' }, { id: 'asc' }],
    select: { id: true, accessKey: true, authorizedXml: true, description: true, buyerRuc: true, buyerName: true, buyerEmail: true, buyerAddress: true },
  });
  const extracted = extractProviderInvoiceCatalog(invoices);
  const [existingProducts, existingCustomers] = await Promise.all([
    db.cooperativeProduct.findMany({ where: { cooperativeId: company.id } }),
    db.cooperativeCustomer.findMany({ where: { cooperativeId: company.id } }),
  ]);
  const descriptions = new Set(existingProducts.map((product) => normalizeCatalogText(product.description)));
  const codes = new Set(existingProducts.map((product) => product.code));
  const customerIds = new Set(existingCustomers.map((customer) => customer.identification));
  const servicesToCreate = extracted.services.filter((service) => !descriptions.has(service.key) && !codes.has(service.code));
  const customersToCreate = extracted.customers.filter((customer) => !customerIds.has(customer.identification));
  const report = {
    mode: apply ? (productionApply ? 'APPLY_PRODUCTION_CONFIRMED' : 'APPLY_LOCAL') : 'DRY_RUN', generatedAt: new Date().toISOString(), company,
    invoicesRead: invoices.length,
    services: { extracted: extracted.services.length, create: servicesToCreate.length, duplicates: extracted.services.length - servicesToCreate.length },
    customers: { extracted: extracted.customers.length, create: customersToCreate.length, duplicates: extracted.customers.length - customersToCreate.length },
    ambiguous: extracted.ambiguous,
    servicesToCreate,
    customersToCreate,
  };
  if (apply) await db.$transaction(async (tx) => {
    for (const service of servicesToCreate) {
      const created = await tx.cooperativeProduct.create({ data: { cooperativeId: company.id, code: service.code, name: service.name, description: service.description, unitPriceCents: service.unitPriceCents, vatBps: service.vatBps } });
      await tx.auditLog.create({ data: { action: 'IMPORT_PROVIDER_INVOICE_SERVICE', entityType: 'CooperativeProduct', entityId: created.id, reason: 'Catálogo derivado de facturas autorizadas', after: service as never } });
    }
    for (const customer of customersToCreate) {
      const created = await tx.cooperativeCustomer.create({ data: { cooperativeId: company.id, identification: customer.identification, legalName: customer.legalName, email: customer.email, address: customer.address } });
      await tx.auditLog.create({ data: { action: 'IMPORT_PROVIDER_INVOICE_CUSTOMER', entityType: 'CooperativeCustomer', entityId: created.id, reason: 'Cliente derivado de facturas autorizadas', after: customer as never } });
    }
  });
  const output = path.resolve('reports', `provider-catalog-${providerRuc}-${apply ? 'applied' : 'dry-run'}.json`);
  await fs.mkdir(path.dirname(output), { recursive: true });
  await fs.writeFile(output, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  process.stdout.write(`${JSON.stringify({ ...report, servicesToCreate: undefined, customersToCreate: undefined }, null, 2)}\nReporte: ${output}\n`);
} finally {
  await db.$disconnect();
}
