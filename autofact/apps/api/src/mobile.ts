import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { audit, db, userOf } from './lib.js';
import { readArtifact } from './artifacts.js';
import { extractExpenseDetails, generateExpensePdf } from './ride.js';
import { taxpayerProvider } from './sri.js';
import { sendMobileAccessInvitation } from './notifications.js';
import { issueCooperativeInvoice } from './cooperative-control.js';
import { companyExpenseInput, companySupplierInput, decodeEvidence, processPortalSyncBatch } from './portal-sync.js';
import { companyAccountQuery, companyPaymentInput, companyTreasuryQuery, effectiveBalanceStatus, effectiveBalanceStatusWhere, preparedPortalExpenseAccount, recordCompanyPayment } from './company-accounts.js';
import { ensurePrimaryCashAccount, resolveTreasuryAccount, setSingleDefaultAccount, treasuryAccountInput, treasuryAccountUpdateInput } from './company-treasury.js';
import { assertCompanyPermission, effectiveCompanyRole, permissionsForRole, rolePermissions, type CompanyPermission } from './company-permissions.js';

async function member(req: FastifyRequest) {
  const actor = userOf(req);
  if (actor.role !== 'MEMBER' || !actor.driverId) {
    throw Object.assign(new Error('Acceso exclusivo para socios'), { statusCode: 403 });
  }
  const driver = await db.driver.findUnique({
    where: { id: actor.driverId },
    include: {
      cooperative: { select: { id: true, legalName: true, ruc: true } },
      signatures: { where: { status: 'VALID', expiresAt: { gt: new Date() } }, select: { expiresAt: true }, take: 1 },
    },
  });
  if (!driver || driver.deletedAt) throw Object.assign(new Error('El socio ya no está disponible'), { statusCode: 403 });
  return { actor, driver };
}

async function companyAccount(req: FastifyRequest, permission?: CompanyPermission) {
  const actor = userOf(req);
  if (actor.role !== 'OPERATOR' || !actor.email.endsWith('@company.local')) {
    throw Object.assign(new Error('Acceso exclusivo para empresas'), { statusCode: 403 });
  }
  const assignment = await db.cooperativeAssignment.findFirst({
    where: { userId: actor.id },
    include: {
      cooperative: {
        include: {
          signatures: { where: { status: 'VALID', expiresAt: { gt: new Date() } }, select: { expiresAt: true }, take: 1 },
        },
      },
    },
  });
  if (!assignment?.cooperative || assignment.cooperative.deletedAt) {
    throw Object.assign(new Error('La empresa ya no está disponible'), { statusCode: 403 });
  }
  if (permission) assertCompanyPermission(assignment.companyPortalRole, permission);
  return { actor, company: assignment.cooperative, assignment };
}

const companyRoleInput = z.object({
  role: z.enum(['COMPANY_ADMIN', 'SALES', 'PURCHASES', 'TREASURY', 'ACCOUNTANT', 'READ_ONLY']),
});

const period = z.object({
  year: z.coerce.number().int().min(2020).max(2100).default(new Date().getFullYear()),
  month: z.coerce.number().int().min(1).max(12).optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  search: z.string().trim().max(80).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(30),
});

const companyCustomerInput = z.object({
  identification: z.string().trim().regex(/^(?:\d{10}|\d{13})$/),
  legalName: z.string().trim().min(2).max(200).optional(),
  email: z.string().trim().email().optional().or(z.literal('')),
  address: z.string().trim().max(300).optional().or(z.literal('')),
  active: z.boolean().default(true),
});

const companyProductInput = z.object({
  code: z.string().trim().min(1).max(30),
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().min(2).max(300),
  unitPriceCents: z.number().int().positive(),
  vatBps: z.union([z.literal(0), z.literal(1500)]),
  active: z.boolean().default(true),
});

export const companyInvoiceInput = z.object({
  buyerMode: z.enum(['MEMBER', 'CUSTOMER']),
  buyerId: z.string().cuid(),
  productId: z.string().cuid(),
});

export function companyInvoiceIdempotencyKey(companyId: string, clientKey: string) {
  const key = z.string().trim().min(16).max(128).parse(clientKey);
  return `company-portal:${crypto.createHash('sha256').update(`${companyId}\0${key}`).digest('hex')}`;
}

type CompanyInvoiceResult = Awaited<ReturnType<typeof issueCooperativeInvoice>>;
const companyInvoiceFlights = new Map<string, Promise<CompanyInvoiceResult>>();

function dates(year: number, month?: number, from?: string, to?: string) {
  if (from && to) {
    const end = new Date(`${to}T00:00:00.000Z`);
    end.setUTCDate(end.getUTCDate() + 1);
    return { gte: new Date(`${from}T00:00:00.000Z`), lt: end };
  }
  return month
    ? { gte: new Date(Date.UTC(year, month - 1, 1)), lt: new Date(Date.UTC(year, month, 1)) }
    : { gte: new Date(Date.UTC(year, 0, 1)), lt: new Date(Date.UTC(year + 1, 0, 1)) };
}

export async function registerMobileRoutes(app: FastifyInstance) {
  app.post('/cooperatives/:id/access-invitation', async (req, reply) => {
    const actor = userOf(req);
    if (actor.role !== 'ADMIN') return reply.code(403).send({ message: 'Solo administración puede enviar accesos empresariales' });
    const { id } = req.params as { id: string };
    const cooperative = await db.cooperative.findUniqueOrThrow({ where: { id } });
    if (cooperative.status !== 'ACTIVE' || cooperative.validatedByMock) return reply.code(409).send({ message: 'La empresa debe estar activa y validada con datos reales antes de enviar el acceso' });
    if (!cooperative.email) return reply.code(409).send({ message: 'Registra primero el correo de la empresa' });

    const temporaryPassword = String(crypto.randomInt(10_000_000, 100_000_000));
    const pendingPasswordHash = await bcrypt.hash(temporaryPassword, 12);
    const expiresAt = new Date(Date.now() + 24 * 60 * 60_000);
    const companyAccountEmail = `${cooperative.ruc}@company.local`;
    const assignment = await db.cooperativeAssignment.findFirst({
      where: { cooperativeId: id, user: { role: 'OPERATOR', email: companyAccountEmail } },
      include: { user: true },
    });
    const existing = assignment?.user;
    const unusablePasswordHash = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 12);
    const account = existing
      ? await db.user.update({
          where: { id: existing.id },
          data: {
            name: cooperative.legalName,
            active: true,
            pendingPasswordHash,
            pendingPasswordExpiresAt: expiresAt,
            failedLogins: 0,
            lockedUntil: null,
          },
        })
      : await db.user.create({
          data: {
            email: companyAccountEmail,
            passwordHash: unusablePasswordHash,
            pendingPasswordHash,
            pendingPasswordExpiresAt: expiresAt,
            name: cooperative.legalName,
            role: 'OPERATOR',
            active: true,
            assignments: { create: { cooperativeId: id, companyPortalRole: 'COMPANY_ADMIN' } },
          },
        });
    try {
      await sendMobileAccessInvitation({ recipient: cooperative.email, legalName: cooperative.legalName, identifier: cooperative.ruc, temporaryPassword, expiresAt, accountType: 'COMPANY' });
    } catch (error) {
      if (existing) await db.user.update({ where: { id: account.id }, data: { pendingPasswordHash: existing.pendingPasswordHash, pendingPasswordExpiresAt: existing.pendingPasswordExpiresAt } });
      else await db.user.delete({ where: { id: account.id } });
      throw error;
    }
    await audit(actor.id, existing ? 'SEND_COMPANY_ACCESS_ROTATION' : 'SEND_COMPANY_ACCESS_ACTIVATION', 'Cooperative', id, { recipient: cooperative.email, expiresAt });
    return { ok: true, deliveredTo: cooperative.email, expiresAt, previousPasswordRemainsValid: Boolean(existing) };
  });

  app.post('/drivers/:id/mobile-invitation', async (req, reply) => {
    const actor = userOf(req);
    if (actor.role !== 'ADMIN') return reply.code(403).send({ message: 'Solo administración puede enviar accesos móviles' });
    const { id } = req.params as { id: string };
    const driver = await db.driver.findUniqueOrThrow({ where: { id } });
    if (driver.status !== 'ACTIVE' || driver.validatedByMock) return reply.code(409).send({ message: 'El socio debe estar activo y validado con datos reales antes de enviar el acceso' });
    if (!driver.email) return reply.code(409).send({ message: 'Registra primero el correo del socio' });

    const temporaryPassword = String(crypto.randomInt(10_000_000, 100_000_000));
    const pendingPasswordHash = await bcrypt.hash(temporaryPassword, 12);
    const expiresAt = new Date(Date.now() + 24 * 60 * 60_000);
    const existing = await db.user.findFirst({ where: { driverId: id } });
    const unusablePasswordHash = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 12);
    const account = existing
      ? await db.user.update({
          where: { id: existing.id },
          data: {
            name: driver.legalName,
            active: true,
            pendingPasswordHash,
            pendingPasswordExpiresAt: expiresAt,
            failedLogins: 0,
            lockedUntil: null,
          },
        })
      : await db.user.create({ data: { email: `${driver.ruc}@mobile.local`, passwordHash: unusablePasswordHash, pendingPasswordHash, pendingPasswordExpiresAt: expiresAt, name: driver.legalName, role: 'MEMBER', active: true, driverId: id } });
    try {
      await sendMobileAccessInvitation({ recipient: driver.email, legalName: driver.legalName, identifier: driver.ruc, temporaryPassword, expiresAt });
    } catch (error) {
      if (existing) await db.user.update({ where: { id: account.id }, data: { pendingPasswordHash: existing.pendingPasswordHash, pendingPasswordExpiresAt: existing.pendingPasswordExpiresAt } });
      else await db.user.delete({ where: { id: account.id } });
      throw error;
    }
    await audit(actor.id, existing ? 'SEND_MEMBER_MOBILE_ROTATION' : 'SEND_MEMBER_MOBILE_ACTIVATION', 'Driver', id, { recipient: driver.email, expiresAt });
    return { ok: true, deliveredTo: driver.email, expiresAt, previousPasswordRemainsValid: Boolean(existing) };
  });

  app.put('/drivers/:id/mobile-account', async (req, reply) => {
    if (userOf(req).role !== 'ADMIN') return reply.code(403).send({ message: 'Solo administración puede habilitar el acceso móvil' });
    const { id } = req.params as { id: string };
    const body = z.object({ email: z.string().trim().email().optional(), password: z.string().min(6).max(8), name: z.string().trim().min(2).max(120) }).parse(req.body);
    const driver = await db.driver.findUniqueOrThrow({ where: { id } });
    const existing = await db.user.findFirst({ where: { driverId: id } });
    const data = { email: (body.email || driver.email || `${driver.ruc}@mobile.local`).toLowerCase(), passwordHash: await bcrypt.hash(body.password, 12), name: body.name, role: 'MEMBER' as const, active: true };
    const account = existing
      ? await db.user.update({ where: { id: existing.id }, data })
      : await db.user.create({ data: { ...data, driverId: id } });
    await db.session.updateMany({ where: { userId: account.id, revokedAt: null }, data: { revokedAt: new Date() } });
    await audit(userOf(req).id, existing ? 'ROTATE_MEMBER_MOBILE_ACCOUNT' : 'CREATE_MEMBER_MOBILE_ACCOUNT', 'Driver', id, { email: account.email });
    return { id: account.id, email: account.email, name: account.name, active: account.active };
  });

  app.get('/mobile/me', async (req) => {
    const actor = userOf(req);
    if (actor.role === 'OPERATOR' && actor.email.endsWith('@company.local')) {
      const { company, assignment } = await companyAccount(req);
      const portalRole = effectiveCompanyRole(assignment.companyPortalRole);
      return {
        accountType: 'COMPANY',
        user: { id: actor.id, email: actor.email, role: actor.role },
        cooperative: { id: company.id, ruc: company.ruc, legalName: company.legalName, email: company.email, address: company.address, status: company.status, category: company.category, establishment: company.establishment, emissionPoint: company.emissionPoint, defaultDescription: company.defaultDescription, defaultVatBps: company.defaultVatBps },
        signature: company.signatures[0] ? { active: true, expiresAt: company.signatures[0].expiresAt } : { active: false },
        capabilities: { viewMembers: true, issueInvoices: Boolean(company.signatures[0]) && company.status === 'ACTIVE' && company.category !== 'C' && !company.validatedByMock, manageSchedules: false },
        portalAccess: { role: portalRole, permissions: permissionsForRole(portalRole) },
      };
    }
    const { actor: memberActor, driver } = await member(req);
    return {
      accountType: 'MEMBER',
      user: { id: memberActor.id, email: memberActor.email },
      driver: { id: driver.id, ruc: driver.ruc, legalName: driver.legalName, tradeName: driver.tradeName, email: driver.email, billingMode: driver.billingMode, status: driver.status, establishment: driver.establishment, emissionPoint: driver.emissionPoint },
      cooperative: driver.cooperative,
      signature: driver.signatures[0] ? { active: true, expiresAt: driver.signatures[0].expiresAt } : { active: false },
    };
  });

  app.get('/mobile/company/dashboard', async (req) => {
    const { company } = await companyAccount(req);
    const query = period.pick({ year: true, month: true }).parse(req.query);
    const range = dates(query.year, query.month);
    const [sales, purchases, portalPurchases, members] = await Promise.all([
      db.cooperativeMemberInvoice.aggregate({ where: { cooperativeId: company.id, environment: 'PRODUCTION', status: 'AUTHORIZED', authorizedAt: range }, _sum: { totalCents: true, vatCents: true }, _count: true }),
      db.cooperativeExpense.aggregate({ where: { cooperativeId: company.id, issuedAt: range }, _sum: { totalCents: true, vatCents: true }, _count: true }),
      db.companyExpenseRecord.aggregate({ where: { cooperativeId: company.id, cooperativeExpenseId: null, issuedAt: range }, _sum: { totalCents: true, vatCents: true }, _count: true }),
      db.driver.count({ where: { cooperativeId: company.id, deletedAt: null, status: 'ACTIVE' } }),
    ]);
    const combinedPurchases = {
      _sum: { totalCents: (purchases._sum.totalCents ?? 0) + (portalPurchases._sum.totalCents ?? 0), vatCents: (purchases._sum.vatCents ?? 0) + (portalPurchases._sum.vatCents ?? 0) },
      _count: purchases._count + portalPurchases._count,
    };
    return { sales, purchases: combinedPurchases, members, balanceCents: (sales._sum.totalCents ?? 0) - combinedPurchases._sum.totalCents };
  });

  app.get('/mobile/company/invoices', async (req) => {
    const { company } = await companyAccount(req, 'SALES_VIEW'); const q = period.parse(req.query); const range = dates(q.year, q.month, q.from, q.to);
    const where = { cooperativeId: company.id, environment: 'PRODUCTION' as const, status: 'AUTHORIZED' as const, authorizedAt: range };
    const [items, total] = await Promise.all([
      db.cooperativeMemberInvoice.findMany({ where, select: { id: true, establishment: true, emissionPoint: true, sequence: true, accessKey: true, description: true, subtotalCents: true, vatCents: true, totalCents: true, authorizedAt: true, buyerName: true, buyerRuc: true }, orderBy: { authorizedAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      db.cooperativeMemberInvoice.count({ where }),
    ]);
    return { items, total, page: q.page, pageSize: q.pageSize };
  });

  app.get('/mobile/company/expenses', async (req) => {
    const { company } = await companyAccount(req, 'EXPENSES_VIEW'); const q = period.parse(req.query); const range = dates(q.year, q.month, q.from, q.to);
    const where = { cooperativeId: company.id, issuedAt: range };
    const [received, portal] = await Promise.all([
      db.cooperativeExpense.findMany({ where, select: { id: true, accessKey: true, issuerRuc: true, issuerName: true, documentNumber: true, issuedAt: true, subtotalCents: true, vatCents: true, totalCents: true, description: true } }),
      db.companyExpenseRecord.findMany({ where: { ...where, cooperativeExpenseId: null }, include: { supplier: { select: { identification: true, legalName: true } } } }),
    ]);
    const items = [
      ...received.map((item) => ({ ...item, source: 'AUTOFACT', documentType: 'INVOICE', paymentMethod: 'UNCLASSIFIED', syncState: 'SYNCED', hasPdf: true, hasXml: true, hasEvidence: false })),
      ...portal.map((item) => ({ id: item.id, accessKey: item.accessKey, issuerRuc: item.supplier?.identification ?? '', issuerName: item.supplier?.legalName ?? item.responsible ?? 'Gasto interno', documentNumber: item.documentNumber ?? 'Sin comprobante', issuedAt: item.issuedAt, subtotalCents: item.subtotalCents, vatCents: item.vatCents, totalCents: item.totalCents, description: item.description, source: 'COMPANY_PORTAL', documentType: item.documentType, paymentMethod: item.paymentMethod, paymentReference: item.paymentReference, paymentDate: item.paymentDate, dueAt: item.dueAt, syncState: item.syncState, syncError: item.syncError, reason: item.reason, responsible: item.responsible, sharedId: item.sharedId, hasPdf: false, hasXml: false, hasEvidence: Boolean(item.evidence) })),
    ].sort((a, b) => b.issuedAt.getTime() - a.issuedAt.getTime());
    const start = (q.page - 1) * q.pageSize;
    return { items: items.slice(start, start + q.pageSize), total: items.length, page: q.page, pageSize: q.pageSize };
  });

  app.get('/mobile/company/members', async (req) => {
    const { company } = await companyAccount(req);
    return db.driver.findMany({ where: { cooperativeId: company.id, deletedAt: null }, select: { id: true, ruc: true, legalName: true, tradeName: true, email: true, status: true, billingMode: true }, orderBy: { legalName: 'asc' } });
  });

  app.put('/mobile/company/profile', async (req) => {
    const { actor, company } = await companyAccount(req, 'SETTINGS_MANAGE');
    const body = z.object({
      email: z.string().trim().email(),
      address: z.string().trim().max(300).optional().or(z.literal('')),
      defaultDescription: z.string().trim().min(2).max(300),
      defaultVatBps: z.union([z.literal(0), z.literal(1500)]),
    }).parse(req.body);
    const updated = await db.cooperative.update({
      where: { id: company.id },
      data: { email: body.email, address: body.address || null, defaultDescription: body.defaultDescription, defaultVatBps: body.defaultVatBps },
      select: { id: true, ruc: true, legalName: true, email: true, address: true, defaultDescription: true, defaultVatBps: true },
    });
    await audit(actor.id, 'UPDATE_COMPANY_PORTAL_PROFILE', 'Cooperative', company.id, { email: updated.email });
    return updated;
  });

  app.get('/mobile/company/access/roles', async (req) => {
    const { company } = await companyAccount(req, 'SETTINGS_MANAGE');
    const assignments = await db.cooperativeAssignment.findMany({
      where: { cooperativeId: company.id, user: { role: 'OPERATOR', active: true } },
      include: { user: { select: { id: true, name: true, email: true, active: true } } },
      orderBy: { user: { name: 'asc' } },
    });
    return {
      roles: Object.entries(rolePermissions).map(([role, permissions]) => ({ role, permissions: [...permissions] })),
      users: assignments.map((item) => ({
        userId: item.userId,
        name: item.user.name,
        email: item.user.email,
        active: item.user.active,
        role: effectiveCompanyRole(item.companyPortalRole),
      })),
    };
  });

  app.put('/mobile/company/access/roles/:userId', async (req, reply) => {
    const { actor, company } = await companyAccount(req, 'SETTINGS_MANAGE');
    const { userId } = req.params as { userId: string };
    const idempotencyKey = String(req.headers['idempotency-key'] || '');
    if (!idempotencyKey) return reply.code(400).send({ message: 'Idempotency-Key requerido' });
    const body = companyRoleInput.parse(req.body);
    const current = await db.cooperativeAssignment.findUniqueOrThrow({
      where: { userId_cooperativeId: { userId, cooperativeId: company.id } },
      include: { user: { select: { id: true, name: true, email: true, role: true } } },
    });
    if (current.user.role !== 'OPERATOR') return reply.code(409).send({ message: 'Solo se administran usuarios del portal empresarial' });
    const previousRole = effectiveCompanyRole(current.companyPortalRole);
    if (previousRole === 'COMPANY_ADMIN' && body.role !== 'COMPANY_ADMIN') {
      const administrators = await db.cooperativeAssignment.count({ where: { cooperativeId: company.id, companyPortalRole: 'COMPANY_ADMIN', user: { active: true } } });
      const legacyAdministrators = await db.cooperativeAssignment.count({ where: { cooperativeId: company.id, companyPortalRole: null, user: { active: true, role: 'OPERATOR', email: { endsWith: '@company.local' } } } });
      if (administrators + legacyAdministrators <= 1) return reply.code(409).send({ message: 'La empresa debe conservar al menos un administrador' });
    }
    const existingAudit = await db.auditLog.findFirst({ where: { entityType: 'CooperativeAssignment', entityId: `${company.id}:${userId}`, after: { path: ['idempotencyKey'], equals: idempotencyKey } } });
    if (existingAudit) return { userId, role: body.role, permissions: permissionsForRole(body.role), idempotent: true };
    const updated = await db.cooperativeAssignment.update({
      where: { userId_cooperativeId: { userId, cooperativeId: company.id } },
      data: { companyPortalRole: body.role },
    });
    await audit(actor.id, 'UPDATE_COMPANY_PORTAL_ROLE', 'CooperativeAssignment', `${company.id}:${userId}`, { idempotencyKey, previousRole, role: body.role, targetEmail: current.user.email });
    return { userId: updated.userId, role: body.role, permissions: permissionsForRole(body.role) };
  });

  app.get('/mobile/company/customers', async (req) => {
    const { company } = await companyAccount(req, 'SALES_VIEW');
    return db.cooperativeCustomer.findMany({ where: { cooperativeId: company.id }, orderBy: { legalName: 'asc' } });
  });

  app.post('/mobile/company/customers', async (req, reply) => {
    const { actor, company } = await companyAccount(req, 'SALES_MANAGE');
    const body = companyCustomerInput.parse(req.body);
    const taxpayer = await taxpayerProvider.lookup(body.identification);
    const customer = await db.cooperativeCustomer.upsert({
      where: { cooperativeId_identification: { cooperativeId: company.id, identification: taxpayer.ruc } },
      create: { cooperativeId: company.id, identification: taxpayer.ruc, legalName: body.legalName || taxpayer.legalName, email: body.email || taxpayer.email || null, address: body.address || taxpayer.address || null, active: body.active },
      update: { legalName: body.legalName || taxpayer.legalName, email: body.email || taxpayer.email || null, address: body.address || taxpayer.address || null, active: body.active },
    });
    await audit(actor.id, 'UPSERT_COMPANY_PORTAL_CUSTOMER', 'CooperativeCustomer', customer.id, { identification: customer.identification });
    return reply.code(201).send(customer);
  });

  app.put('/mobile/company/customers/:id', async (req) => {
    const { actor, company } = await companyAccount(req, 'SALES_MANAGE');
    const { id } = req.params as { id: string };
    const body = companyCustomerInput.parse(req.body);
    await db.cooperativeCustomer.findFirstOrThrow({ where: { id, cooperativeId: company.id } });
    const customer = await db.cooperativeCustomer.update({ where: { id }, data: { legalName: body.legalName, email: body.email || null, address: body.address || null, active: body.active } });
    await audit(actor.id, 'UPDATE_COMPANY_PORTAL_CUSTOMER', 'CooperativeCustomer', id, { active: customer.active });
    return customer;
  });

  app.get('/mobile/company/products', async (req) => {
    const { company } = await companyAccount(req, 'SALES_VIEW');
    return db.cooperativeProduct.findMany({ where: { cooperativeId: company.id }, orderBy: { name: 'asc' } });
  });

  app.post('/mobile/company/products', async (req, reply) => {
    const { actor, company } = await companyAccount(req, 'SALES_MANAGE');
    const body = companyProductInput.parse(req.body);
    const product = await db.cooperativeProduct.create({ data: { cooperativeId: company.id, ...body } });
    await audit(actor.id, 'CREATE_COMPANY_PORTAL_PRODUCT', 'CooperativeProduct', product.id, { code: product.code });
    return reply.code(201).send(product);
  });

  app.put('/mobile/company/products/:id', async (req) => {
    const { actor, company } = await companyAccount(req, 'SALES_MANAGE');
    const { id } = req.params as { id: string };
    const body = companyProductInput.parse(req.body);
    await db.cooperativeProduct.findFirstOrThrow({ where: { id, cooperativeId: company.id } });
    const product = await db.cooperativeProduct.update({ where: { id }, data: body });
    await audit(actor.id, 'UPDATE_COMPANY_PORTAL_PRODUCT', 'CooperativeProduct', id, { active: product.active });
    return product;
  });

  app.get('/mobile/company/suppliers', async (req) => {
    const { company } = await companyAccount(req, 'PROVIDERS_VIEW');
    return db.companySupplier.findMany({ where: { cooperativeId: company.id }, orderBy: { legalName: 'asc' } });
  });

  app.post('/mobile/company/suppliers', async (req, reply) => {
    const { actor, company } = await companyAccount(req, 'PROVIDERS_MANAGE');
    const idempotencyKey = String(req.headers['idempotency-key'] || '');
    if (!idempotencyKey) return reply.code(400).send({ message: 'Idempotency-Key requerido' });
    const previous = await db.portalSyncOperation.findUnique({ where: { idempotencyKey } });
    if (previous) {
      if (previous.cooperativeId !== company.id || previous.entityType !== 'PROVIDER') return reply.code(409).send({ message: 'La clave de idempotencia ya fue utilizada' });
      return db.companySupplier.findFirstOrThrow({ where: { id: previous.entityId, cooperativeId: company.id } });
    }
    const body = companySupplierInput.parse(req.body);
    const supplier = await db.$transaction(async (tx) => {
      const item = await tx.companySupplier.upsert({
        where: { cooperativeId_identification: { cooperativeId: company.id, identification: body.identification } },
        create: { cooperativeId: company.id, identification: body.identification, legalName: body.legalName, email: body.email || null, address: body.address || null, phone: body.phone || null, active: body.active },
        update: { legalName: body.legalName, email: body.email || null, address: body.address || null, phone: body.phone || null, active: body.active, syncState: 'PENDING', syncError: null },
      });
      await tx.portalSyncOperation.create({ data: { cooperativeId: company.id, sharedId: item.sharedId, idempotencyKey, origin: 'COMPANY_PORTAL', entityType: 'PROVIDER', entityId: item.id, action: 'UPSERT', payload: { identification: item.identification } } });
      return item;
    });
    await audit(actor.id, 'UPSERT_COMPANY_PORTAL_SUPPLIER', 'CompanySupplier', supplier.id, { sharedId: supplier.sharedId, identification: supplier.identification, syncState: supplier.syncState });
    void processPortalSyncBatch(app.log);
    return reply.code(201).send(supplier);
  });

  app.put('/mobile/company/suppliers/:id', async (req, reply) => {
    const { actor, company } = await companyAccount(req, 'PROVIDERS_MANAGE');
    const { id } = req.params as { id: string };
    const idempotencyKey = String(req.headers['idempotency-key'] || '');
    if (!idempotencyKey) return reply.code(400).send({ message: 'Idempotency-Key requerido' });
    const previous = await db.portalSyncOperation.findUnique({ where: { idempotencyKey } });
    if (previous) return db.companySupplier.findFirstOrThrow({ where: { id: previous.entityId, cooperativeId: company.id } });
    const body = companySupplierInput.parse(req.body);
    const current = await db.companySupplier.findFirstOrThrow({ where: { id, cooperativeId: company.id } });
    const supplier = await db.$transaction(async (tx) => {
      const item = await tx.companySupplier.update({ where: { id }, data: { identification: body.identification, legalName: body.legalName, email: body.email || null, address: body.address || null, phone: body.phone || null, active: body.active, syncState: 'PENDING', syncError: null } });
      await tx.portalSyncOperation.create({ data: { cooperativeId: company.id, sharedId: item.sharedId, idempotencyKey, origin: 'COMPANY_PORTAL', entityType: 'PROVIDER', entityId: item.id, action: 'UPDATE', payload: { beforeIdentification: current.identification, identification: item.identification } } });
      return item;
    });
    await audit(actor.id, 'UPDATE_COMPANY_PORTAL_SUPPLIER', 'CompanySupplier', supplier.id, { sharedId: supplier.sharedId, active: supplier.active });
    void processPortalSyncBatch(app.log);
    return supplier;
  });

  app.post('/mobile/company/expenses', async (req, reply) => {
    const { actor, company } = await companyAccount(req, 'EXPENSES_MANAGE');
    const idempotencyKey = String(req.headers['idempotency-key'] || '');
    if (!idempotencyKey) return reply.code(400).send({ message: 'Idempotency-Key requerido' });
    const previous = await db.companyExpenseRecord.findUnique({ where: { idempotencyKey }, include: { supplier: true } });
    if (previous) {
      if (previous.cooperativeId !== company.id) return reply.code(409).send({ message: 'La clave de idempotencia ya fue utilizada' });
      return previous;
    }
    const body = companyExpenseInput.parse(req.body);
    const supplier = body.supplierId ? await db.companySupplier.findFirstOrThrow({ where: { id: body.supplierId, cooperativeId: company.id, active: true } }) : null;
    if (body.accessKey) {
      const duplicate = await db.companyExpenseRecord.findUnique({ where: { accessKey: body.accessKey } });
      if (duplicate) return reply.code(409).send({ message: 'Este comprobante ya fue registrado' });
    }
    const evidence = decodeEvidence(body.evidence);
    const expense = await db.$transaction(async (tx) => {
      const treasuryAccount = body.paymentMethod === 'CREDIT' ? null : await resolveTreasuryAccount({ cooperativeId: company.id, method: body.paymentMethod, requestedId: body.treasuryAccountId, client: tx });
      const item = await tx.companyExpenseRecord.create({ data: {
        cooperativeId: company.id,
        supplierId: supplier?.id,
        idempotencyKey,
        documentType: body.documentType,
        documentNumber: body.documentNumber || null,
        accessKey: body.accessKey || null,
        issuedAt: new Date(body.issuedAt),
        description: body.description,
        subtotalCents: body.subtotalCents,
        vatCents: body.vatCents,
        totalCents: body.totalCents,
        paymentMethod: body.paymentMethod,
        paymentReference: body.paymentReference || null,
        paymentDate: body.paymentDate ? new Date(body.paymentDate) : null,
        dueAt: body.dueAt ? new Date(body.dueAt) : null,
        reason: body.reason || null,
        responsible: body.responsible || null,
        ...(evidence ?? {}),
      } });
      await tx.companyAccountEntry.create({ data: {
        cooperativeId: company.id,
        ...preparedPortalExpenseAccount(item, supplier),
      } });
      await tx.portalSyncOperation.create({ data: { cooperativeId: company.id, sharedId: item.sharedId, idempotencyKey: `sync:${idempotencyKey}`, origin: 'COMPANY_PORTAL', entityType: 'EXPENSE', entityId: item.id, action: 'CREATE', payload: { documentType: item.documentType, totalCents: item.totalCents, supplierId: item.supplierId } } });
      if (body.paymentMethod !== 'CREDIT') {
        const movement = await tx.companyTreasuryMovement.create({ data: {
          cooperativeId: company.id,
          treasuryAccountId: treasuryAccount!.id,
          companyExpenseId: item.id,
          idempotencyKey: `treasury:${idempotencyKey}`,
          accountType: treasuryAccount!.accountType,
          direction: 'OUTFLOW',
          paymentMethod: body.paymentMethod,
          amountCents: item.totalCents,
          movementAt: new Date(body.paymentDate!),
          reference: body.paymentReference || null,
          description: `Pago ${item.documentNumber || item.description}`,
        } });
        await tx.portalSyncOperation.create({ data: {
          cooperativeId: company.id, sharedId: movement.sharedId, idempotencyKey: `sync:treasury:${idempotencyKey}`,
          origin: 'COMPANY_PORTAL', entityType: 'TREASURY', entityId: movement.id, action: 'REGISTER',
          payload: { expenseId: item.id, treasuryAccountId: treasuryAccount!.id, amountCents: movement.amountCents, direction: movement.direction, accountType: movement.accountType },
        } });
      }
      return item;
    });
    await audit(actor.id, 'CREATE_COMPANY_PORTAL_EXPENSE', 'CompanyExpenseRecord', expense.id, { sharedId: expense.sharedId, documentType: expense.documentType, paymentMethod: expense.paymentMethod, syncState: expense.syncState, hasEvidence: Boolean(evidence) }, body.reason || undefined);
    void processPortalSyncBatch(app.log);
    return reply.code(201).send({ ...expense, evidence: undefined, supplier });
  });

  app.get('/mobile/company/accounts', async (req) => {
    const { company } = await companyAccount(req, 'ACCOUNTS_VIEW');
    const query = companyAccountQuery.parse(req.query);
    const issuedAt = dates(query.year, query.month);
    const now = new Date();
    const baseWhere = {
      cooperativeId: company.id,
      direction: query.direction,
      issuedAt,
      ...(query.search ? { OR: [
        { counterpartyName: { contains: query.search, mode: 'insensitive' as const } },
        { counterpartyIdentification: { contains: query.search } },
        { documentNumber: { contains: query.search, mode: 'insensitive' as const } },
      ] } : {}),
    };
    const where = { AND: [baseWhere, effectiveBalanceStatusWhere(query.status, now)] };
    const [rows, totals, overdue] = await Promise.all([
      db.companyAccountEntry.findMany({
        where,
        include: { payments: { orderBy: { paidAt: 'desc' }, take: 5 } },
        orderBy: [{ dueAt: 'asc' }, { issuedAt: 'desc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      db.companyAccountEntry.aggregate({ where, _count: true, _sum: { totalCents: true, paidCents: true } }),
      db.companyAccountEntry.aggregate({ where: { AND: [where, { status: { not: 'PAID' }, dueAt: { lt: now } }] }, _sum: { totalCents: true, paidCents: true } }),
    ]);
    const mapped = rows.map((item) => ({ ...item, outstandingCents: Math.max(0, item.totalCents - item.paidCents), effectiveStatus: effectiveBalanceStatus(item.status, item.dueAt, now) }));
    const totalCents = totals._sum.totalCents || 0;
    const paidCents = totals._sum.paidCents || 0;
    const overdueCents = Math.max(0, (overdue._sum.totalCents || 0) - (overdue._sum.paidCents || 0));
    return {
      items: mapped,
      page: query.page,
      pageSize: query.pageSize,
      totalPages: Math.max(1, Math.ceil(totals._count / query.pageSize)),
      totals: { documents: totals._count, totalCents, paidCents, outstandingCents: totalCents - paidCents, overdueCents },
    };
  });

  app.put('/mobile/company/accounts/:id/due-date', async (req, reply) => {
    const { actor, company } = await companyAccount(req, 'ACCOUNTS_MANAGE'); const { id } = req.params as { id: string };
    const idempotencyKey = String(req.headers['idempotency-key'] || '');
    if (!idempotencyKey) return reply.code(400).send({ message: 'Idempotency-Key requerido' });
    const body = z.object({ dueAt: z.string().datetime({ offset: true }).nullable() }).parse(req.body);
    const previous = await db.portalSyncOperation.findUnique({ where: { idempotencyKey } });
    if (previous) {
      if (previous.cooperativeId !== company.id || previous.entityType !== 'ACCOUNT' || previous.entityId !== id) return reply.code(409).send({ message: 'La clave de idempotencia ya fue utilizada' });
      return db.companyAccountEntry.findFirstOrThrow({ where: { id, cooperativeId: company.id } });
    }
    const account = await db.$transaction(async (tx) => {
      const current = await tx.companyAccountEntry.findFirstOrThrow({ where: { id, cooperativeId: company.id } });
      const updated = await tx.companyAccountEntry.update({ where: { id }, data: { dueAt: body.dueAt ? new Date(body.dueAt) : null } });
      await tx.portalSyncOperation.create({ data: { cooperativeId: company.id, sharedId: updated.sharedId, idempotencyKey, origin: 'COMPANY_PORTAL', entityType: 'ACCOUNT', entityId: id, action: 'UPDATE_DUE_DATE', payload: { previousDueAt: current.dueAt, dueAt: updated.dueAt } } });
      return updated;
    });
    await audit(actor.id, 'UPDATE_COMPANY_ACCOUNT_DUE_DATE', 'CompanyAccountEntry', id, { sharedId: account.sharedId, dueAt: account.dueAt });
    void processPortalSyncBatch(app.log);
    return account;
  });

  app.post('/mobile/company/accounts/:id/payments', async (req, reply) => {
    const { actor, company } = await companyAccount(req, 'TREASURY_MANAGE'); const { id } = req.params as { id: string };
    const idempotencyKey = String(req.headers['idempotency-key'] || '');
    if (!idempotencyKey) return reply.code(400).send({ message: 'Idempotency-Key requerido' });
    const input = companyPaymentInput.parse(req.body);
    const payment = await recordCompanyPayment({ cooperativeId: company.id, accountEntryId: id, idempotencyKey, input });
    await audit(actor.id, 'REGISTER_COMPANY_ACCOUNT_PAYMENT', 'CompanyAccountPayment', payment.id, { sharedId: payment.sharedId, accountEntryId: id, amountCents: payment.amountCents, syncState: payment.syncState });
    void processPortalSyncBatch(app.log);
    return reply.code(201).send(payment);
  });

  app.get('/mobile/company/treasury/accounts', async (req) => {
    const { company } = await companyAccount(req, 'TREASURY_VIEW');
    await ensurePrimaryCashAccount(company.id);
    const [accounts, movements] = await Promise.all([
      db.companyTreasuryAccount.findMany({ where: { cooperativeId: company.id }, orderBy: [{ accountType: 'asc' }, { isDefault: 'desc' }, { name: 'asc' }] }),
      db.companyTreasuryMovement.groupBy({
        by: ['treasuryAccountId', 'direction'],
        where: { cooperativeId: company.id, treasuryAccountId: { not: null } },
        _sum: { amountCents: true },
      }),
    ]);
    const balances = new Map<string, number>();
    for (const movement of movements) {
      if (!movement.treasuryAccountId) continue;
      const signed = (movement._sum.amountCents || 0) * (movement.direction === 'INFLOW' ? 1 : -1);
      balances.set(movement.treasuryAccountId, (balances.get(movement.treasuryAccountId) || 0) + signed);
    }
    return { items: accounts.map((item) => ({ ...item, balanceCents: balances.get(item.id) || 0 })) };
  });

  app.post('/mobile/company/treasury/accounts', async (req, reply) => {
    const { actor, company } = await companyAccount(req, 'TREASURY_MANAGE');
    const idempotencyKey = String(req.headers['idempotency-key'] || '');
    if (!idempotencyKey) return reply.code(400).send({ message: 'Idempotency-Key requerido' });
    const previous = await db.portalSyncOperation.findUnique({ where: { idempotencyKey } });
    if (previous) {
      if (previous.cooperativeId !== company.id || previous.entityType !== 'TREASURY_ACCOUNT') return reply.code(409).send({ message: 'La clave de idempotencia ya fue utilizada' });
      return db.companyTreasuryAccount.findFirstOrThrow({ where: { id: previous.entityId, cooperativeId: company.id } });
    }
    const body = treasuryAccountInput.parse(req.body);
    const account = await db.$transaction(async (tx) => {
      const item = await tx.companyTreasuryAccount.create({ data: {
        cooperativeId: company.id,
        name: body.name,
        accountType: body.accountType,
        bankName: body.accountType === 'BANK' ? body.bankName || null : null,
        accountNumberMasked: body.accountType === 'BANK' ? body.accountNumberMasked || null : null,
        active: body.active,
        isDefault: body.isDefault,
      } });
      if (body.isDefault) await setSingleDefaultAccount(tx, company.id, body.accountType, item.id);
      await tx.portalSyncOperation.create({ data: {
        cooperativeId: company.id, sharedId: item.sharedId, idempotencyKey,
        origin: 'COMPANY_PORTAL', entityType: 'TREASURY_ACCOUNT', entityId: item.id, action: 'CREATE',
        payload: { name: item.name, accountType: item.accountType, active: item.active, isDefault: body.isDefault },
      } });
      if (body.initialBalanceCents > 0) {
        const movement = await tx.companyTreasuryMovement.create({ data: {
          cooperativeId: company.id, treasuryAccountId: item.id, idempotencyKey: `opening:${idempotencyKey}`,
          accountType: item.accountType, direction: 'INFLOW', paymentMethod: 'OPENING_BALANCE',
          amountCents: body.initialBalanceCents, movementAt: new Date(), description: `Saldo inicial de ${item.name}`,
        } });
        await tx.portalSyncOperation.create({ data: {
          cooperativeId: company.id, sharedId: movement.sharedId, idempotencyKey: `sync:opening:${idempotencyKey}`,
          origin: 'COMPANY_PORTAL', entityType: 'TREASURY', entityId: movement.id, action: 'OPENING_BALANCE',
          payload: { treasuryAccountId: item.id, amountCents: body.initialBalanceCents },
        } });
      }
      return body.isDefault ? tx.companyTreasuryAccount.findUniqueOrThrow({ where: { id: item.id } }) : item;
    });
    await audit(actor.id, 'CREATE_COMPANY_TREASURY_ACCOUNT', 'CompanyTreasuryAccount', account.id, { sharedId: account.sharedId, name: account.name, accountType: account.accountType, active: account.active, isDefault: account.isDefault, initialBalanceCents: body.initialBalanceCents });
    void processPortalSyncBatch(app.log);
    return reply.code(201).send(account);
  });

  app.put('/mobile/company/treasury/accounts/:id', async (req, reply) => {
    const { actor, company } = await companyAccount(req, 'TREASURY_MANAGE'); const { id } = req.params as { id: string };
    const idempotencyKey = String(req.headers['idempotency-key'] || '');
    if (!idempotencyKey) return reply.code(400).send({ message: 'Idempotency-Key requerido' });
    const previous = await db.portalSyncOperation.findUnique({ where: { idempotencyKey } });
    if (previous) {
      if (previous.cooperativeId !== company.id || previous.entityType !== 'TREASURY_ACCOUNT' || previous.entityId !== id) return reply.code(409).send({ message: 'La clave de idempotencia ya fue utilizada' });
      return db.companyTreasuryAccount.findFirstOrThrow({ where: { id, cooperativeId: company.id } });
    }
    const body = treasuryAccountUpdateInput.parse(req.body);
    const account = await db.$transaction(async (tx) => {
      const current = await tx.companyTreasuryAccount.findFirstOrThrow({ where: { id, cooperativeId: company.id } });
      if (current.isDefault && (!body.isDefault || !body.active || body.accountType !== current.accountType)) {
        throw Object.assign(new Error('Primero defina otra cuenta predeterminada del mismo tipo'), { statusCode: 409 });
      }
      if (body.accountType !== current.accountType) {
        const movements = await tx.companyTreasuryMovement.count({ where: { cooperativeId: company.id, treasuryAccountId: id } });
        if (movements) throw Object.assign(new Error('No se puede cambiar el tipo de una cuenta con movimientos'), { statusCode: 409 });
      }
      const updated = await tx.companyTreasuryAccount.update({ where: { id }, data: {
        name: body.name, accountType: body.accountType,
        bankName: body.accountType === 'BANK' ? body.bankName || null : null,
        accountNumberMasked: body.accountType === 'BANK' ? body.accountNumberMasked || null : null,
        active: body.active, isDefault: body.isDefault, syncState: 'PENDING', syncError: null,
      } });
      if (body.isDefault) await setSingleDefaultAccount(tx, company.id, body.accountType, id);
      await tx.portalSyncOperation.create({ data: {
        cooperativeId: company.id, sharedId: updated.sharedId, idempotencyKey,
        origin: 'COMPANY_PORTAL', entityType: 'TREASURY_ACCOUNT', entityId: updated.id, action: 'UPDATE',
        payload: { name: updated.name, accountType: updated.accountType, active: updated.active, isDefault: body.isDefault },
      } });
      return tx.companyTreasuryAccount.findUniqueOrThrow({ where: { id } });
    });
    await audit(actor.id, 'UPDATE_COMPANY_TREASURY_ACCOUNT', 'CompanyTreasuryAccount', account.id, { sharedId: account.sharedId, name: account.name, accountType: account.accountType, active: account.active, isDefault: account.isDefault });
    void processPortalSyncBatch(app.log);
    return account;
  });

  app.get('/mobile/company/treasury', async (req) => {
    const { company } = await companyAccount(req, 'TREASURY_VIEW');
    await ensurePrimaryCashAccount(company.id);
    const query = companyTreasuryQuery.parse(req.query);
    const movementAt = dates(query.year, query.month);
    const items = await db.companyTreasuryMovement.findMany({
      where: {
        cooperativeId: company.id,
        movementAt,
      },
      include: { treasuryAccount: { select: { id: true, name: true, accountType: true, isDefault: true } } },
      orderBy: [{ movementAt: 'desc' }, { createdAt: 'desc' }],
      take: 1_000,
    });
    const filtered = items.filter((item) =>
      (!query.accountType || item.accountType === query.accountType)
      && (!query.direction || item.direction === query.direction)
      && (!query.search || `${item.description} ${item.reference || ''}`.toLocaleLowerCase().includes(query.search.toLocaleLowerCase()))
    );
    const summarize = (rows: typeof items) => {
      const inflowCents = rows.filter((item) => item.direction === 'INFLOW').reduce((sum, item) => sum + item.amountCents, 0);
      const outflowCents = rows.filter((item) => item.direction === 'OUTFLOW').reduce((sum, item) => sum + item.amountCents, 0);
      return { inflowCents, outflowCents, netCents: inflowCents - outflowCents, movements: rows.length };
    };
    return { items: filtered, totals: summarize(filtered), cash: summarize(items.filter((item) => item.accountType === 'CASH')), bank: summarize(items.filter((item) => item.accountType === 'BANK')) };
  });

  app.get('/mobile/company/sync-operations', async (req) => {
    const { company } = await companyAccount(req, 'SETTINGS_MANAGE');
    const query = z.object({ state: z.enum(['PENDING', 'PROCESSING', 'SYNCED', 'ERROR']).optional(), take: z.coerce.number().int().min(1).max(100).default(30) }).parse(req.query);
    return db.portalSyncOperation.findMany({ where: { cooperativeId: company.id, ...(query.state ? { state: query.state } : {}) }, orderBy: { createdAt: 'desc' }, take: query.take });
  });

  app.post('/mobile/company/sync-operations/:id/retry', async (req, reply) => {
    const { actor, company } = await companyAccount(req, 'SETTINGS_MANAGE'); const { id } = req.params as { id: string };
    const operation = await db.portalSyncOperation.findFirstOrThrow({ where: { id, cooperativeId: company.id } });
    if (operation.state !== 'ERROR') return reply.code(409).send({ message: 'Solo se pueden reintentar sincronizaciones con error' });
    const updated = await db.portalSyncOperation.update({ where: { id }, data: { state: 'PENDING', attempts: 0, nextAttemptAt: new Date(), processedAt: null, lastError: null } });
    await audit(actor.id, 'RETRY_COMPANY_PORTAL_SYNC', 'PortalSyncOperation', id, { entityType: operation.entityType, entityId: operation.entityId });
    void processPortalSyncBatch(app.log);
    return updated;
  });

  app.get('/mobile/company/buyers', async (req) => {
    const { company } = await companyAccount(req, 'SALES_VIEW');
    const [members, customers] = await Promise.all([
      db.driver.findMany({ where: { cooperativeId: company.id, deletedAt: null, status: 'ACTIVE' }, select: { id: true, ruc: true, legalName: true }, orderBy: { legalName: 'asc' } }),
      db.cooperativeCustomer.findMany({ where: { cooperativeId: company.id, active: true }, select: { id: true, identification: true, legalName: true }, orderBy: { legalName: 'asc' } }),
    ]);
    return { members: members.map((item) => ({ ...item, buyerMode: 'MEMBER' })), customers: customers.map((item) => ({ id: item.id, ruc: item.identification, legalName: item.legalName, buyerMode: 'CUSTOMER' })) };
  });

  app.post('/mobile/company/invoices', async (req, reply) => {
    const { actor, company } = await companyAccount(req, 'SALES_MANAGE');
    if (req.headers['x-confirm-production'] !== 'true') return reply.code(409).send({ message: 'Confirma que la emisión se enviará al motor central en producción' });
    const clientKey = String(req.headers['idempotency-key'] || '');
    if (!clientKey) return reply.code(400).send({ message: 'Idempotency-Key requerido' });
    const key = companyInvoiceIdempotencyKey(company.id, clientKey);
    const body = companyInvoiceInput.parse(req.body);
    const previous = await db.cooperativeMemberInvoice.findUnique({ where: { idempotencyKey: key } });
    if (previous) return previous;

    let flight = companyInvoiceFlights.get(key);
    const created = !flight;
    if (!flight) {
      flight = (async () => {
        const product = await db.cooperativeProduct.findFirstOrThrow({ where: { id: body.productId, cooperativeId: company.id, active: true } });
        const vatBps = z.union([z.literal(0), z.literal(1500)]).parse(product.vatBps);
        await audit(actor.id, 'ISSUE_COMPANY_INVOICE_REQUESTED', 'Cooperative', company.id, { buyerMode: body.buyerMode, buyerId: body.buyerId, productId: product.id, source: 'COMPANY_PORTAL' });
        try {
          const invoice = await issueCooperativeInvoice({ cooperativeId: company.id, idempotencyKey: key, body: { buyerMode: body.buyerMode, buyerId: body.buyerId, description: product.description, subtotalCents: product.unitPriceCents, vatBps, environment: 'PRODUCTION' } });
          await audit(actor.id, 'ISSUE_COMPANY_INVOICE_MOBILE', 'CooperativeMemberInvoice', invoice.id, { cooperativeId: company.id, buyerMode: body.buyerMode, productId: product.id, status: invoice.status });
          return invoice;
        } catch (error) {
          const recorded = await db.cooperativeMemberInvoice.findUnique({ where: { idempotencyKey: key } });
          await audit(actor.id, 'ISSUE_COMPANY_INVOICE_FAILED', recorded ? 'CooperativeMemberInvoice' : 'Cooperative', recorded?.id ?? company.id, { cooperativeId: company.id, productId: product.id, status: recorded?.status ?? 'NOT_CREATED', error: error instanceof Error ? error.message : 'Error de emisión' });
          if (recorded) return recorded;
          throw error;
        }
      })();
      companyInvoiceFlights.set(key, flight);
    }
    try {
      const invoice = await flight;
      return reply.code(created ? 201 : 200).send(invoice);
    } finally {
      if (created && companyInvoiceFlights.get(key) === flight) companyInvoiceFlights.delete(key);
    }
  });

  app.get('/mobile/company/invoices/:id/:kind', async (req, reply) => {
    const { company } = await companyAccount(req, 'SALES_VIEW'); const { id, kind } = req.params as { id: string; kind: string };
    const invoice = await db.cooperativeMemberInvoice.findFirstOrThrow({ where: { id, cooperativeId: company.id } });
    const content = kind === 'pdf' ? invoice.ridePdf : kind === 'xml' ? invoice.authorizedXml : null;
    if (!content) return reply.code(404).send({ message: 'Documento no disponible' });
    const number = `${invoice.establishment}-${invoice.emissionPoint}-${String(invoice.sequence).padStart(9, '0')}`;
    return reply.header('Content-Type', kind === 'pdf' ? 'application/pdf' : 'application/xml; charset=utf-8').header('Content-Disposition', `attachment; filename="factura-${number}.${kind}"`).send(Buffer.from(content));
  });

  app.get('/mobile/company/expenses/:id/detail', async (req) => {
    const { company } = await companyAccount(req, 'EXPENSES_VIEW'); const { id } = req.params as { id: string };
    const expense = await db.cooperativeExpense.findFirst({ where: { id, cooperativeId: company.id } });
    if (expense) {
      const details = extractExpenseDetails(expense as never);
      return { id: expense.id, source: 'AUTOFACT', documentType: 'INVOICE', accessKey: expense.accessKey, issuerRuc: expense.issuerRuc, issuerName: expense.issuerName, documentNumber: expense.documentNumber, issuedAt: expense.issuedAt, subtotalCents: expense.subtotalCents, vatCents: expense.vatCents, totalCents: expense.totalCents, description: details.map((detail) => detail.description).filter(Boolean).join(' · '), details };
    }
    const portalExpense = await db.companyExpenseRecord.findFirstOrThrow({ where: { id, cooperativeId: company.id }, include: { supplier: true } });
    return { id: portalExpense.id, sharedId: portalExpense.sharedId, source: 'COMPANY_PORTAL', documentType: portalExpense.documentType, accessKey: portalExpense.accessKey, issuerRuc: portalExpense.supplier?.identification ?? null, issuerName: portalExpense.supplier?.legalName ?? null, documentNumber: portalExpense.documentNumber, issuedAt: portalExpense.issuedAt, subtotalCents: portalExpense.subtotalCents, vatCents: portalExpense.vatCents, totalCents: portalExpense.totalCents, description: portalExpense.description, reason: portalExpense.reason, responsible: portalExpense.responsible, syncState: portalExpense.syncState, syncError: portalExpense.syncError, hasEvidence: Boolean(portalExpense.evidence), details: [{ description: portalExpense.description, quantity: 1, subtotalCents: portalExpense.subtotalCents }] };
  });

  app.get('/mobile/company/expenses/:id/:kind', async (req, reply) => {
    const { company } = await companyAccount(req, 'EXPENSES_VIEW'); const { id, kind } = req.params as { id: string; kind: string };
    const expense = await db.cooperativeExpense.findFirst({ where: { id, cooperativeId: company.id } });
    if (expense && kind === 'xml') return reply.header('Content-Type', 'application/xml; charset=utf-8').header('Content-Disposition', `attachment; filename="compra-${expense.documentNumber}.xml"`).send(Buffer.from(expense.xml));
    if (expense && kind === 'pdf') { const pdf = await generateExpensePdf({ company, expense }); return reply.header('Content-Type', 'application/pdf').header('Content-Disposition', `attachment; filename="compra-${expense.documentNumber}.pdf"`).send(pdf); }
    if (kind === 'evidence') {
      const portalExpense = await db.companyExpenseRecord.findFirstOrThrow({ where: { id, cooperativeId: company.id } });
      if (!portalExpense.evidence) return reply.code(404).send({ message: 'Este gasto no tiene evidencia adjunta' });
      return reply.header('Content-Type', portalExpense.evidenceMime || 'application/octet-stream').header('Content-Disposition', `attachment; filename="${portalExpense.evidenceName || 'evidencia'}"`).send(Buffer.from(portalExpense.evidence));
    }
    return reply.code(404).send({ message: 'Documento no encontrado' });
  });

  app.get('/mobile/dashboard', async (req) => {
    const { driver } = await member(req);
    const query = period.pick({ year: true, month: true }).parse(req.query);
    const range = dates(query.year, query.month);
    const [sales, purchases, recentSales, recentPurchases] = await Promise.all([
      db.invoice.aggregate({ where: { driverId: driver.id, environment: 'PRODUCTION', status: 'AUTHORIZED', authorizedAt: range }, _sum: { totalCents: true, vatCents: true }, _count: true }),
      db.expense.aggregate({ where: { driverId: driver.id, issuedAt: range }, _sum: { totalCents: true, vatCents: true }, _count: true }),
      db.invoice.findMany({ where: { driverId: driver.id, environment: 'PRODUCTION', status: 'AUTHORIZED' }, orderBy: { authorizedAt: 'desc' }, take: 5 }),
      db.expense.findMany({ where: { driverId: driver.id }, orderBy: { issuedAt: 'desc' }, take: 5 }),
    ]);
    return { sales, purchases, balanceCents: (sales._sum.totalCents ?? 0) - (purchases._sum.totalCents ?? 0), recentSales, recentPurchases };
  });

  app.get('/mobile/invoices', async (req) => {
    const { driver } = await member(req); const q = period.parse(req.query); const range = dates(q.year, q.month, q.from, q.to);
    const where = { driverId: driver.id, environment: 'PRODUCTION' as const, authorizedAt: range, ...(q.search ? { OR: [{ accessKey: { contains: q.search } }, { description: { contains: q.search, mode: 'insensitive' as const } }] } : {}) };
    const [items, total] = await Promise.all([
      db.invoice.findMany({ where, include: { artifacts: { select: { kind: true } } }, orderBy: { authorizedAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      db.invoice.count({ where }),
    ]);
    return { items: items.map((item) => { const detail = (item.sriResponse ?? {}) as Record<string, unknown>; return { ...item, buyerName: detail.buyerName ?? null, buyerRuc: detail.buyerRuc ?? null }; }), total, page: q.page, pageSize: q.pageSize };
  });

  app.get('/mobile/expenses', async (req) => {
    const { driver } = await member(req); const q = period.parse(req.query); const range = dates(q.year, q.month, q.from, q.to);
    const where = { driverId: driver.id, issuedAt: range, ...(q.search ? { OR: [{ issuerName: { contains: q.search, mode: 'insensitive' as const } }, { issuerRuc: { contains: q.search } }, { documentNumber: { contains: q.search } }] } : {}) };
    const [items, total] = await Promise.all([db.expense.findMany({
      where,
      select: { id: true, accessKey: true, issuerRuc: true, issuerName: true, documentNumber: true, issuedAt: true, subtotalCents: true, vatCents: true, totalCents: true, description: true, createdAt: true },
      orderBy: { issuedAt: 'desc' },
      skip: (q.page - 1) * q.pageSize,
      take: q.pageSize,
    }), db.expense.count({ where })]);
    return { items, total, page: q.page, pageSize: q.pageSize };
  });

  app.get('/mobile/customers', async (req) => {
    const { driver } = await member(req); const search = z.object({ search: z.string().trim().max(80).optional() }).parse(req.query).search;
    return db.driverCustomer.findMany({ where: { driverId: driver.id, active: true, ...(search ? { OR: [{ legalName: { contains: search, mode: 'insensitive' } }, { identification: { contains: search } }] } : {}) }, orderBy: { legalName: 'asc' }, take: 100 });
  });

  app.post('/mobile/taxpayers/lookup', async (req) => {
    await member(req);
    const { identification } = z.object({ identification: z.string().trim().regex(/^\d{10}(?:\d{3})?$/) }).parse(req.body);
    return taxpayerProvider.lookup(identification);
  });

  app.post('/mobile/company/taxpayers/lookup', async (req) => {
    await companyAccount(req, 'PROVIDERS_MANAGE');
    const { identification } = z.object({
      identification: z.string().trim().regex(/^(?:\d{10}|\d{13})$/),
    }).parse(req.body);
    return taxpayerProvider.lookup(identification);
  });

  app.post('/mobile/customers', async (req, reply) => {
    const { actor, driver } = await member(req);
    const body = z.object({ identification: z.string().trim().regex(/^\d{10}(?:\d{3})?$/), legalName: z.string().trim().max(160).optional().or(z.literal('')), email: z.string().trim().email().optional().or(z.literal('')), address: z.string().trim().max(300).optional().or(z.literal('')) }).parse(req.body);
    const taxpayer = await taxpayerProvider.lookup(body.identification);
    const customer = await db.driverCustomer.create({ data: { driverId: driver.id, identification: taxpayer.ruc, legalName: body.legalName || taxpayer.legalName, email: body.email || taxpayer.email || null, address: body.address || taxpayer.address || null } });
    await audit(actor.id, 'CREATE_MOBILE_CUSTOMER', 'DriverCustomer', customer.id, { identification: customer.identification, legalName: customer.legalName });
    return reply.code(201).send(customer);
  });

  app.get('/mobile/products', async (req) => {
    const { driver } = await member(req);
    const search = z.object({ search: z.string().trim().max(80).optional() }).parse(req.query).search;
    return db.driverProduct.findMany({ where: { driverId: driver.id, active: true, ...(search ? { OR: [{ name: { contains: search, mode: 'insensitive' } }, { code: { contains: search, mode: 'insensitive' } }, { description: { contains: search, mode: 'insensitive' } }] } : {}) }, orderBy: { name: 'asc' }, take: 100 });
  });

  app.post('/mobile/products', async (req, reply) => {
    const { actor, driver } = await member(req);
    const body = z.object({ code: z.string().trim().min(1).max(30), name: z.string().trim().min(2).max(100), description: z.string().trim().min(2).max(300), unitPriceCents: z.number().int().positive(), vatBps: z.union([z.literal(0), z.literal(1500)]) }).parse(req.body);
    const product = await db.driverProduct.create({ data: { driverId: driver.id, ...body } });
    await audit(actor.id, 'CREATE_MOBILE_PRODUCT', 'DriverProduct', product.id, { code: product.code, name: product.name });
    return reply.code(201).send(product);
  });

  app.put('/mobile/products/:id', async (req) => {
    const { actor, driver } = await member(req); const { id } = req.params as { id: string };
    const body = z.object({ code: z.string().trim().min(1).max(30), name: z.string().trim().min(2).max(100), description: z.string().trim().min(2).max(300), unitPriceCents: z.number().int().positive(), vatBps: z.union([z.literal(0), z.literal(1500)]), active: z.boolean().default(true) }).parse(req.body);
    await db.driverProduct.findFirstOrThrow({ where: { id, driverId: driver.id } });
    const product = await db.driverProduct.update({ where: { id }, data: body });
    await audit(actor.id, 'UPDATE_MOBILE_PRODUCT', 'DriverProduct', id, body);
    return product;
  });

  app.get('/mobile/invoices/:id/:kind', async (req, reply) => {
    const { driver } = await member(req); const { id, kind } = req.params as { id: string; kind: string };
    const invoice = await db.invoice.findFirstOrThrow({ where: { id, driverId: driver.id } });
    const artifactKind = kind === 'pdf' ? 'RIDE_PDF' : kind === 'xml' ? 'AUTHORIZED_XML' : '';
    if (!artifactKind) return reply.code(404).send({ message: 'Documento no encontrado' });
    const artifact = await db.artifact.findFirst({ where: { invoiceId: id, kind: artifactKind } });
    if (!artifact) return reply.code(404).send({ message: 'Documento no disponible' });
    const content = await readArtifact(artifact.storageKey); const number = `${invoice.establishment}-${invoice.emissionPoint}-${String(invoice.sequence).padStart(9, '0')}`;
    return reply.header('Content-Type', kind === 'pdf' ? 'application/pdf' : 'application/xml; charset=utf-8').header('Content-Disposition', `attachment; filename="factura-${number}.${kind}"`).send(content);
  });

  app.get('/mobile/expenses/:id/detail', async (req) => {
    const { driver } = await member(req); const { id } = req.params as { id: string };
    const expense = await db.expense.findFirstOrThrow({ where: { id, driverId: driver.id } });
    const details = extractExpenseDetails(expense);
    return {
      id: expense.id,
      accessKey: expense.accessKey,
      issuerRuc: expense.issuerRuc,
      issuerName: expense.issuerName,
      documentNumber: expense.documentNumber,
      issuedAt: expense.issuedAt,
      subtotalCents: expense.subtotalCents,
      vatCents: expense.vatCents,
      totalCents: expense.totalCents,
      description: details.map((detail) => detail.description).filter(Boolean).join(' · '),
      details,
    };
  });

  app.get('/mobile/expenses/:id/:kind', async (req, reply) => {
    const { driver } = await member(req); const { id, kind } = req.params as { id: string; kind: string };
    const expense = await db.expense.findFirstOrThrow({ where: { id, driverId: driver.id } });
    if (kind === 'xml') return reply.header('Content-Type', 'application/xml; charset=utf-8').header('Content-Disposition', `attachment; filename="compra-${expense.documentNumber}.xml"`).send(Buffer.from(expense.xml));
    if (kind === 'pdf') { const pdf = await generateExpensePdf({ company: driver, expense }); return reply.header('Content-Type', 'application/pdf').header('Content-Disposition', `attachment; filename="compra-${expense.documentNumber}.pdf"`).send(pdf); }
    return reply.code(404).send({ message: 'Documento no encontrado' });
  });
}
