import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { Prisma } from '@prisma/client';
import ExcelJS from 'exceljs';
import { z } from 'zod';
import { config } from './config.js';
import { assertCooperativeAccess, audit, db, userOf } from './lib.js';
import { issueDirectToSri } from './sri-direct.js';
import { generateExpensePdf, generateFinancialReportPdf, generateRidePdf } from './ride.js';
import { notifyAlertByEmail, notifyAuthorizedCooperativeInvoice } from './notifications.js';
import { taxpayerProvider } from './sri.js';
import { generateFinancialExcel } from './financial-excel.js';

const customerInput = z.object({
  identification: z.string().trim().regex(/^(?:\d{10}|\d{13})$/),
  legalName: z.string().trim().max(200).optional().or(z.literal('')),
  email: z.string().trim().email().optional().or(z.literal('')),
  address: z.string().trim().max(300).optional(),
  active: z.boolean().default(true),
});

const companyInvoiceInput = z.object({
  buyerMode: z.enum(['MEMBER', 'CUSTOMER', 'FINAL_CONSUMER']),
  buyerId: z.string().optional(),
  description: z.string().trim().min(2).max(300),
  subtotalCents: z.number().int().positive(),
  vatBps: z.union([z.literal(0), z.literal(1500)]),
  environment: z.enum(['TESTING', 'PRODUCTION']),
});

const companyRuleInput = companyInvoiceInput.omit({ environment: true }).extend({
  weekdays: z.array(z.number().int().min(1).max(7)).min(1),
  localTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  environment: z.enum(['TESTING', 'PRODUCTION']),
  active: z.boolean().default(true),
});

function xmlValue(xml: string, tag: string) {
  const match = xml.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i'));
  return match?.[1]?.replace(/<!\[CDATA\[|\]\]>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').trim();
}

function cents(value: string | number | undefined) {
  const amount = Number(value || 0);
  if (!Number.isFinite(amount) || amount < 0) throw Object.assign(new Error('Importe inválido en el archivo'), { statusCode: 400 });
  return Math.round(amount * 100);
}

function parseDate(value: string) {
  const text = value.trim();
  const local = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  const date = local
    ? new Date(Date.UTC(Number(local[3]), Number(local[2]) - 1, Number(local[1]), 12))
    : new Date(`${text.slice(0, 10)}T12:00:00Z`);
  if (Number.isNaN(date.getTime())) throw Object.assign(new Error(`Fecha inválida: ${value}`), { statusCode: 400 });
  return date;
}

type ImportedRow = {
  accessKey: string; issuerRuc: string; issuerName: string; buyerRuc: string;
  documentNumber: string; issuedAt: Date; subtotal: number; vat: number; total: number;
  description: string; raw: Buffer;
};

function parseXml(bytes: Buffer): ImportedRow {
  const xml = bytes.toString('utf8').replace(/^\uFEFF/, '');
  const accessKey = xmlValue(xml, 'claveAcceso') || xmlValue(xml, 'numeroAutorizacion') || '';
  const issuerRuc = xmlValue(xml, 'ruc') || '';
  const buyerRuc = xmlValue(xml, 'identificacionComprador') || '';
  const issue = xmlValue(xml, 'fechaEmision') || '';
  if (!/^\d{49}$/.test(accessKey) || !issuerRuc || !buyerRuc || !issue) throw Object.assign(new Error('El XML no contiene una factura electrónica completa'), { statusCode: 400 });
  const subtotal = cents(xmlValue(xml, 'totalSinImpuestos'));
  const total = cents(xmlValue(xml, 'importeTotal'));
  const establishment = xmlValue(xml, 'estab') || '';
  const emissionPoint = xmlValue(xml, 'ptoEmi') || '';
  const sequence = xmlValue(xml, 'secuencial') || '';
  return {
    accessKey, issuerRuc, buyerRuc,
    issuerName: xmlValue(xml, 'razonSocial') || 'Emisor',
    documentNumber: [establishment, emissionPoint, sequence].filter(Boolean).join('-'),
    issuedAt: parseDate(issue), subtotal, vat: Math.max(0, total - subtotal), total,
    description: xmlValue(xml, 'descripcion') || 'Factura', raw: bytes,
  };
}

function parseTxt(bytes: Buffer): ImportedRow[] {
  const utf16 = (bytes[0] === 0xff && bytes[1] === 0xfe) || bytes.subarray(0, 200).filter((value) => value === 0).length > 20;
  const text = (utf16 ? new TextDecoder('utf-16le') : new TextDecoder('utf-8')).decode(bytes).replace(/^\uFEFF/, '').replace(/\r/g, '');
  const lines = text.split('\n').filter((line) => line.trim());
  if (lines.length < 2) throw Object.assign(new Error('El reporte TXT no contiene comprobantes'), { statusCode: 400 });
  const delimiter = ['\t', ';', '|', ','].sort((a, b) => lines[0].split(b).length - lines[0].split(a).length)[0];
  const normalize = (value: string) => value.replace(/^"|"$/g, '').trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '');
  const aliases: Record<string, string> = { CLAVE_DE_ACCESO: 'CLAVE_ACCESO', CLAVE_DE_ACCESO_NRO_AUTORIZACION: 'CLAVE_ACCESO', FECHA_DE_EMISION: 'FECHA_EMISION', VALOR_TOTAL: 'IMPORTE_TOTAL', TOTAL: 'IMPORTE_TOTAL', NUMERO_COMPROBANTE: 'SERIE_COMPROBANTE', RUC_DEL_EMISOR: 'RUC_EMISOR', IDENTIFICACION_DEL_RECEPTOR: 'IDENTIFICACION_RECEPTOR', RUC_CEDULA_PASAPORTE_RECEPTOR: 'IDENTIFICACION_RECEPTOR' };
  const headers = lines[0].split(delimiter).map((value) => aliases[normalize(value)] || normalize(value));
  const index = Object.fromEntries(headers.map((name, position) => [name, position]));
  for (const required of ['CLAVE_ACCESO', 'FECHA_EMISION', 'IMPORTE_TOTAL']) if (index[required] === undefined) throw Object.assign(new Error(`El TXT no contiene la columna ${required}`), { statusCode: 400 });
  return lines.slice(1).map((line) => {
    const values = line.split(delimiter); const value = (name: string) => String(values[index[name]] || '').replace(/^"|"$/g, '').trim();
    const accessKey = value('CLAVE_ACCESO'); const total = cents(value('IMPORTE_TOTAL')); const subtotal = value('VALOR_SIN_IMPUESTOS') ? cents(value('VALOR_SIN_IMPUESTOS')) : total; const vat = value('IVA') ? cents(value('IVA')) : Math.max(0, total - subtotal);
    if (!/^\d{49}$/.test(accessKey)) throw Object.assign(new Error('El reporte contiene una clave de acceso inválida'), { statusCode: 400 });
    return { accessKey, issuerRuc: value('RUC_EMISOR') || accessKey.slice(10, 23), issuerName: value('RAZON_SOCIAL_EMISOR') || 'Emisor', buyerRuc: value('IDENTIFICACION_RECEPTOR'), documentNumber: value('SERIE_COMPROBANTE'), issuedAt: parseDate(value('FECHA_EMISION')), subtotal, vat, total, description: value('TIPO_COMPROBANTE') || 'Factura', raw: bytes };
  });
}

async function resolveBuyer(cooperativeId: string, mode: string, buyerId?: string) {
  if (mode === 'FINAL_CONSUMER') return { mode, memberId: null, customerId: null, ruc: '9999999999999', legalName: 'CONSUMIDOR FINAL', email: 'consumidor-final@example.local', address: 'ECUADOR' };
  if (!buyerId) throw Object.assign(new Error('Selecciona el socio o cliente'), { statusCode: 400 });
  if (mode === 'MEMBER') {
    const member = await db.driver.findFirstOrThrow({ where: { id: buyerId, cooperativeId, deletedAt: null, status: 'ACTIVE' } });
    return { mode, memberId: member.id, customerId: null, ruc: member.ruc, legalName: member.legalName, email: member.email || undefined, address: 'ECUADOR' };
  }
  const customer = await db.cooperativeCustomer.findFirstOrThrow({ where: { id: buyerId, cooperativeId, active: true } });
  return { mode, memberId: null, customerId: customer.id, ruc: customer.identification, legalName: customer.legalName, email: customer.email || undefined, address: customer.address || 'ECUADOR' };
}

export async function issueCooperativeInvoice(input: {
  cooperativeId: string; idempotencyKey: string; body: z.infer<typeof companyInvoiceInput>;
}) {
  const existing = await db.cooperativeMemberInvoice.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
  if (existing) return existing;
  const cooperative = await db.cooperative.findUniqueOrThrow({ where: { id: input.cooperativeId }, include: { signatures: { where: { status: 'VALID', expiresAt: { gt: new Date() } }, orderBy: { createdAt: 'desc' }, take: 1 } } });
  if (cooperative.category === 'C') throw Object.assign(new Error('Los perfiles AD solo pueden descargar facturas recibidas; no tienen funciones de emisión'), { statusCode: 409 });
  if (cooperative.status !== 'ACTIVE') throw Object.assign(new Error('La empresa debe estar activa'), { statusCode: 409 });
  if (!cooperative.signatures[0]) throw Object.assign(new Error('La empresa necesita una firma electrónica vigente'), { statusCode: 409 });
  if (input.body.environment === 'PRODUCTION' && cooperative.validatedByMock) throw Object.assign(new Error('La validación simulada no permite facturar en producción'), { statusCode: 409 });
  const buyer = await resolveBuyer(cooperative.id, input.body.buyerMode, input.body.buyerId);
  const vatCents = Math.round(input.body.subtotalCents * input.body.vatBps / 10000);
  const invoice = await db.$transaction(async (tx) => {
    const fresh = await tx.cooperative.update({ where: { id: cooperative.id }, data: { nextSequence: { increment: 1 } } });
    return tx.cooperativeMemberInvoice.create({ data: { cooperativeId: cooperative.id, memberId: buyer.memberId, customerId: buyer.customerId, idempotencyKey: input.idempotencyKey, environment: input.body.environment, establishment: cooperative.establishment, emissionPoint: cooperative.emissionPoint, sequence: fresh.nextSequence - 1, description: input.body.description, subtotalCents: input.body.subtotalCents, vatCents, totalCents: input.body.subtotalCents + vatCents, buyerRuc: buyer.ruc, buyerName: buyer.legalName, buyerEmail: buyer.email, buyerAddress: buyer.address, status: 'PROCESSING' } });
  });
  const emitter = { ...cooperative, tradeName: cooperative.legalName };
  try {
    const result = await issueDirectToSri({ driver: emitter, cooperative: buyer, signature: cooperative.signatures[0], sequence: invoice.sequence, description: invoice.description, subtotalCents: invoice.subtotalCents, vatCents: invoice.vatCents, vatBps: input.body.vatBps, environment: input.body.environment === 'PRODUCTION' ? 'production' : 'testing' });
    const authorized = result.authorization?.estado === 'AUTORIZADO' || result.authorization?.estadoAutorizacion === 'AUTORIZADO';
    const received = result.reception?.estado === 'RECIBIDA';
    const updated = await db.cooperativeMemberInvoice.update({ where: { id: invoice.id }, data: { accessKey: result.accessKey, status: authorized ? 'AUTHORIZED' : received ? 'PENDING' : 'REJECTED', authorizedAt: authorized ? new Date(result.authorization?.fechaAutorizacion || Date.now()) : null, sriResponse: { reception: result.reception, authorization: result.authorization }, authorizedXml: Buffer.from(result.signedXml) } });
    if (authorized) {
      const authorization = { ...result.authorization, fechaAutorizacion: result.authorization?.fechaAutorizacion || new Date().toISOString() };
      const ride = await generateRidePdf({ invoice: updated, driver: emitter, cooperative: buyer, authorization });
      const completed = await db.cooperativeMemberInvoice.update({ where: { id: updated.id }, data: { ridePdf: ride } });
      await notifyAuthorizedCooperativeInvoice(completed.id);
      return completed;
    }
    await notifyAlertByEmail({ cooperativeId: cooperative.id, environment: invoice.environment, deduplicationKey: `company-invoice:${invoice.id}`, title: 'Factura de empresa no autorizada', message: `La factura ${invoice.establishment}-${invoice.emissionPoint}-${String(invoice.sequence).padStart(9, '0')} no fue autorizada por el SRI.`, kind: 'INVOICE_NOT_PROCESSED', technicalDetail: { reception: result.reception, authorization: result.authorization } });
    return updated;
  } catch (error) {
    await db.cooperativeMemberInvoice.update({ where: { id: invoice.id }, data: { status: 'PENDING', sriResponse: { error: error instanceof Error ? error.message : 'Error SRI' } } });
    await notifyAlertByEmail({ cooperativeId: cooperative.id, environment: invoice.environment, deduplicationKey: `company-invoice:${invoice.id}`, title: 'Error al emitir factura de empresa', message: `No se pudo completar la factura ${invoice.establishment}-${invoice.emissionPoint}-${String(invoice.sequence).padStart(9, '0')}.`, kind: 'INVOICE_NOT_PROCESSED', technicalDetail: { error: error instanceof Error ? error.message : 'Error SRI' } });
    throw error;
  }
}

export async function registerCooperativeControlRoutes(app: FastifyInstance) {
  app.post('/cooperatives/:id/manual-import', async (req, reply) => {
    const { id } = req.params as { id: string }; await assertCooperativeAccess(userOf(req), id);
    const file = await req.file(); if (!file || !file.filename.toLowerCase().endsWith('.xlsx')) return reply.code(400).send({ message: 'Selecciona la plantilla Excel .xlsx' });
    const workbook = new ExcelJS.Workbook(); await workbook.xlsx.load(await file.toBuffer() as never); const sheet = workbook.getWorksheet('Facturas') || workbook.worksheets[0];
    if (!sheet) return reply.code(400).send({ message: 'El Excel no contiene la hoja Facturas' });
    const headers = new Map<string, number>(); sheet.getRow(1).eachCell((cell, column) => headers.set(String(cell.value || '').trim().toUpperCase(), column));
    const required = ['TIPO', 'FECHA_EMISION', 'NUMERO_COMPROBANTE', 'RUC_CONTRAPARTE', 'RAZON_SOCIAL', 'SUBTOTAL', 'IVA', 'TOTAL']; const missing = required.filter((name) => !headers.has(name));
    if (missing.length) return reply.code(400).send({ message: `Faltan columnas en el Excel: ${missing.join(', ')}` });
    const rows: Array<Record<string, string>> = []; sheet.eachRow((row, number) => { if (number === 1) return; const item: Record<string, string> = {}; for (const name of required.concat('OBSERVACION')) { const column = headers.get(name); if (column) item[name] = String(row.getCell(column).text || '').trim(); } if (item.TIPO) rows.push(item); });
    let purchases = 0, sales = 0, duplicates = 0;
    for (const [position, row] of rows.entries()) {
      const type = row.TIPO.toUpperCase(); if (!['COMPRA', 'VENTA'].includes(type)) return reply.code(400).send({ message: `Fila ${position + 2}: TIPO debe ser COMPRA o VENTA` });
      const number = row.NUMERO_COMPROBANTE; const match = number.match(/^(\d{3})-(\d{3})-(\d{1,9})$/); if (!match) return reply.code(400).send({ message: `Fila ${position + 2}: nÃºmero de comprobante invÃ¡lido` });
      const issuedAt = parseDate(row.FECHA_EMISION); const subtotal = cents(row.SUBTOTAL); const vat = cents(row.IVA); const total = cents(row.TOTAL); if (Math.abs(subtotal + vat - total) > 1) return reply.code(400).send({ message: `Fila ${position + 2}: SUBTOTAL + IVA no coincide con TOTAL` });
      const fingerprint = crypto.createHash('sha256').update(`${id}|${type}|${number}|${issuedAt.toISOString()}|${total}`).digest('hex');
      try {
        if (type === 'COMPRA') await db.cooperativeExpense.create({ data: { cooperativeId: id, accessKey: `MANUAL-${fingerprint}`, issuerRuc: row.RUC_CONTRAPARTE, issuerName: row.RAZON_SOCIAL, documentNumber: number, issuedAt, subtotalCents: subtotal, vatCents: vat, totalCents: total, description: row.OBSERVACION || 'Compra manual', xml: new TextEncoder().encode(JSON.stringify(row)), sha256: fingerprint } });
        else await db.cooperativeMemberInvoice.create({ data: { cooperativeId: id, idempotencyKey: `manual-company:${fingerprint}`, environment: 'PRODUCTION', establishment: match[1], emissionPoint: match[2], sequence: Number(match[3]), description: row.OBSERVACION || `Venta a ${row.RAZON_SOCIAL}`, subtotalCents: subtotal, vatCents: vat, totalCents: total, status: 'AUTHORIZED', authorizedAt: issuedAt, buyerRuc: row.RUC_CONTRAPARTE, buyerName: row.RAZON_SOCIAL, sriResponse: { importedFrom: 'MANUAL_EXCEL' } } });
        if (type === 'COMPRA') purchases += 1; else sales += 1;
      } catch (error) { if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') { duplicates += 1; continue; } throw error; }
    }
    await audit(userOf(req).id, 'IMPORT_COMPANY_MANUAL_EXCEL', 'Cooperative', id, { purchases, sales, duplicates }); return reply.code(201).send({ purchases, sales, duplicates, total: rows.length });
  });

  app.get('/cooperatives/:id/tax-control', async (req) => {
    const { id } = req.params as { id: string }; await assertCooperativeAccess(userOf(req), id);
    const cooperative = await db.cooperative.findUniqueOrThrow({ where: { id }, include: { signatures: { select: { id: true, expiresAt: true, status: true }, orderBy: { createdAt: 'desc' }, take: 1 }, customers: { orderBy: { legalName: 'asc' } }, drivers: { where: { deletedAt: null, status: 'ACTIVE' }, orderBy: { legalName: 'asc' } }, invoiceRules: { include: { member: { select: { legalName: true } }, customer: { select: { legalName: true } } }, orderBy: { createdAt: 'desc' } } } });
    // XML and RIDE files can be several MB each. Loading them only to discard them made this
    // endpoint increasingly slow as a company accumulated documents. Fetch metadata only and
    // ask PostgreSQL for the two presence flags without transferring the binary contents.
    const [expenses, storedInvoices, invoiceArtifactFlags] = await Promise.all([
      db.cooperativeExpense.findMany({
        where: { cooperativeId: id },
        select: { id: true, cooperativeId: true, accessKey: true, issuerRuc: true, issuerName: true, documentNumber: true, issuedAt: true, subtotalCents: true, vatCents: true, totalCents: true, description: true, sha256: true, createdAt: true },
        orderBy: { issuedAt: 'desc' },
      }),
      db.cooperativeMemberInvoice.findMany({
        where: { cooperativeId: id },
        select: {
          id: true, cooperativeId: true, memberId: true, customerId: true, idempotencyKey: true, environment: true,
          establishment: true, emissionPoint: true, sequence: true, accessKey: true, description: true,
          subtotalCents: true, vatCents: true, totalCents: true, status: true, sriResponse: true,
          buyerRuc: true, buyerName: true, buyerEmail: true, buyerAddress: true, emailSentAt: true,
          authorizedAt: true, createdAt: true,
          member: { select: { legalName: true, ruc: true } },
          customer: { select: { legalName: true, identification: true } },
        },
        orderBy: [{ authorizedAt: 'desc' }, { createdAt: 'desc' }],
      }),
      db.$queryRaw<Array<{ id: string; hasXml: boolean; hasRide: boolean }>>(Prisma.sql`
        SELECT "id", ("authorizedXml" IS NOT NULL) AS "hasXml", ("ridePdf" IS NOT NULL) AS "hasRide"
        FROM "CooperativeMemberInvoice"
        WHERE "cooperativeId" = ${id}
      `),
    ]);
    const flagsByInvoice = new Map(invoiceArtifactFlags.map((row) => [row.id, row]));
    const invoices = storedInvoices.map((row) => ({ ...row, hasXml: flagsByInvoice.get(row.id)?.hasXml ?? false, hasRide: flagsByInvoice.get(row.id)?.hasRide ?? false }));
    const lightweightExpenses = expenses.map((row) => ({ ...row, hasXml: true }));
    return { entityType: 'COOPERATIVE', cooperative, driver: { ...cooperative, cooperative: { id, legalName: cooperative.legalName } }, expenses: lightweightExpenses, invoices };
  });

  app.get('/cooperatives/:id/financial-report.pdf', async (req, reply) => {
    const { id } = req.params as { id: string }; await assertCooperativeAccess(userOf(req), id); const cooperative = await db.cooperative.findUniqueOrThrow({ where: { id } });
    const requestedYear = Number((req.query as { year?: string }).year || new Date().getFullYear());
    const year = Number.isInteger(requestedYear) && requestedYear >= 2000 && requestedYear <= 2200 ? requestedYear : new Date().getFullYear();
    const requestedMonth = Number((req.query as { month?: string }).month || 0);
    const month = Number.isInteger(requestedMonth) && requestedMonth >= 1 && requestedMonth <= 12 ? requestedMonth : undefined;
    const [expenses, invoices] = await Promise.all([db.cooperativeExpense.findMany({ where: { cooperativeId: id } }), db.cooperativeMemberInvoice.findMany({ where: { cooperativeId: id, environment: 'PRODUCTION' } })]);
    const driver = { ...cooperative, entityType: 'COOPERATIVE', cooperative: { legalName: cooperative.legalName } };
    const pdf = await generateFinancialReportPdf({ driver, expenses, invoices, year, month });
    return reply.header('Content-Type', 'application/pdf').header('Content-Disposition', `attachment; filename="control-tributario-${cooperative.ruc}-${year}.pdf"`).send(pdf);
  });

  app.get('/cooperatives/:id/financial-report.xlsx', async (req, reply) => {
    const { id } = req.params as { id: string };
    await assertCooperativeAccess(userOf(req), id);
    const cooperative = await db.cooperative.findUniqueOrThrow({ where: { id } });
    const requestedYear = Number((req.query as { year?: string }).year || new Date().getFullYear());
    const year = Number.isInteger(requestedYear) && requestedYear >= 2000 && requestedYear <= 2200 ? requestedYear : new Date().getFullYear();
    const requestedMonth = Number((req.query as { month?: string }).month || 0);
    const month = Number.isInteger(requestedMonth) && requestedMonth >= 1 && requestedMonth <= 12 ? requestedMonth : undefined;
    const [expenses, invoices] = await Promise.all([
      db.cooperativeExpense.findMany({ where: { cooperativeId: id }, orderBy: { issuedAt: 'asc' } }),
      db.cooperativeMemberInvoice.findMany({
        where: { cooperativeId: id, environment: 'PRODUCTION', status: 'AUTHORIZED' },
        include: { member: { select: { legalName: true, ruc: true } }, customer: { select: { legalName: true, identification: true } } },
        orderBy: [{ authorizedAt: 'asc' }, { createdAt: 'asc' }],
      }),
    ]);
    const belongsToPeriod = (date: Date) => date.getFullYear() === year && (!month || date.getMonth() === month - 1);
    const output = await generateFinancialExcel({
      entityName: cooperative.legalName,
      identification: cooperative.ruc,
      year,
      month,
      sales: invoices.filter((row) => belongsToPeriod(row.authorizedAt || row.createdAt)).map((row) => ({
        date: row.authorizedAt || row.createdAt,
        name: row.buyerName || row.member?.legalName || row.customer?.legalName || 'Cliente no identificado',
        identification: row.buyerRuc || row.member?.ruc || row.customer?.identification || '',
        documentNumber: `${row.establishment}-${row.emissionPoint}-${String(row.sequence).padStart(9, '0')}`,
        accessKey: row.accessKey,
        description: row.description,
        subtotalCents: row.subtotalCents,
        vatCents: row.vatCents,
        totalCents: row.totalCents,
        status: 'AUTORIZADA',
      })),
      purchases: expenses.filter((row) => belongsToPeriod(row.issuedAt)).map((row) => ({
        date: row.issuedAt,
        name: row.issuerName,
        identification: row.issuerRuc,
        documentNumber: row.documentNumber,
        accessKey: row.accessKey,
        description: row.description,
        subtotalCents: row.subtotalCents,
        vatCents: row.vatCents,
        totalCents: row.totalCents,
        status: 'REGISTRADA',
      })),
    });
    const period = month ? `${year}-${String(month).padStart(2, '0')}` : String(year);
    return reply.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').header('Content-Disposition', `attachment; filename="control-tributario-${cooperative.ruc}-${period}.xlsx"`).send(output);
  });

  app.get('/cooperatives/:id/customers', async (req) => { const { id } = req.params as { id: string }; await assertCooperativeAccess(userOf(req), id); return db.cooperativeCustomer.findMany({ where: { cooperativeId: id }, orderBy: { legalName: 'asc' } }); });
  app.post('/cooperatives/:id/customers', async (req, reply) => { const { id } = req.params as { id: string }; await assertCooperativeAccess(userOf(req), id); const data = customerInput.parse(req.body); const taxpayer = await taxpayerProvider.lookup(data.identification); try { const customer = await db.cooperativeCustomer.create({ data: { cooperativeId: id, identification: taxpayer.ruc, legalName: data.legalName || taxpayer.legalName, email: data.email || taxpayer.email || null, address: data.address || taxpayer.address || null, active: data.active } }); await audit(userOf(req).id, 'CREATE_COMPANY_CUSTOMER', 'CooperativeCustomer', customer.id, { ...data, lookupSource: taxpayer.source }); return reply.code(201).send(customer); } catch (error) { if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return reply.code(409).send({ message: 'Este cliente ya está registrado en la empresa' }); throw error; } });
  app.put('/cooperatives/:id/customers/:customerId', async (req) => { const { id, customerId } = req.params as { id: string; customerId: string }; await assertCooperativeAccess(userOf(req), id); const data = customerInput.parse(req.body); return db.cooperativeCustomer.update({ where: { id: customerId, cooperativeId: id }, data: { ...data, email: data.email || null } }); });

  app.post('/cooperatives/:id/invoices', async (req, reply) => {
    const { id } = req.params as { id: string }; await assertCooperativeAccess(userOf(req), id); const key = String(req.headers['idempotency-key'] || ''); if (!key) return reply.code(400).send({ message: 'Idempotency-Key requerido' });
    const body = companyInvoiceInput.parse(req.body); if (body.environment === 'PRODUCTION' && req.headers['x-confirm-production'] !== 'true') return reply.code(409).send({ message: 'Confirma expresamente la factura real de la empresa' });
    const invoice = await issueCooperativeInvoice({ cooperativeId: id, idempotencyKey: key, body }); await audit(userOf(req).id, 'ISSUE_COMPANY_INVOICE', 'CooperativeMemberInvoice', invoice.id, { buyerMode: body.buyerMode, status: invoice.status }); return reply.code(201).send(invoice);
  });

  app.get('/cooperatives/:id/invoices/:invoiceId/xml', async (req, reply) => { const { id, invoiceId } = req.params as { id: string; invoiceId: string }; await assertCooperativeAccess(userOf(req), id); const invoice = await db.cooperativeMemberInvoice.findFirstOrThrow({ where: { id: invoiceId, cooperativeId: id } }); if (!invoice.authorizedXml) return reply.code(404).send({ message: 'XML no disponible' }); return reply.header('Content-Type', 'application/xml').header('Content-Disposition', `attachment; filename="${invoice.accessKey || invoice.id}.xml"`).send(Buffer.from(invoice.authorizedXml)); });
  app.get('/cooperatives/:id/invoices/:invoiceId/pdf', async (req, reply) => { const { id, invoiceId } = req.params as { id: string; invoiceId: string }; await assertCooperativeAccess(userOf(req), id); const invoice = await db.cooperativeMemberInvoice.findFirstOrThrow({ where: { id: invoiceId, cooperativeId: id } }); if (!invoice.ridePdf) return reply.code(404).send({ message: 'RIDE no disponible' }); return reply.header('Content-Type', 'application/pdf').header('Content-Disposition', `attachment; filename="factura-${invoice.establishment}-${invoice.emissionPoint}-${String(invoice.sequence).padStart(9, '0')}.pdf"`).send(Buffer.from(invoice.ridePdf)); });
  app.get('/cooperatives/:id/expenses/:expenseId/xml', async (req, reply) => { const { id, expenseId } = req.params as { id: string; expenseId: string }; await assertCooperativeAccess(userOf(req), id); const expense = await db.cooperativeExpense.findFirstOrThrow({ where: { id: expenseId, cooperativeId: id } }); return reply.header('Content-Type', 'application/xml').header('Content-Disposition', `attachment; filename="${expense.documentNumber || expense.accessKey}.xml"`).send(Buffer.from(expense.xml)); });
  app.get('/cooperatives/:id/expenses/:expenseId/pdf', async (req, reply) => { const { id, expenseId } = req.params as { id: string; expenseId: string }; await assertCooperativeAccess(userOf(req), id); const [company, expense] = await Promise.all([db.cooperative.findUniqueOrThrow({ where: { id } }), db.cooperativeExpense.findFirstOrThrow({ where: { id: expenseId, cooperativeId: id } })]); const pdf = await generateExpensePdf({ company, expense }); return reply.header('Content-Type', 'application/pdf').header('Content-Disposition', `attachment; filename="compra-${expense.documentNumber || expense.accessKey}.pdf"`).send(pdf); });

  app.post('/cooperatives/:id/expenses/import', async (req, reply) => {
    const { id } = req.params as { id: string }; await assertCooperativeAccess(userOf(req), id); const cooperative = await db.cooperative.findUniqueOrThrow({ where: { id } }); const file = await req.file(); if (!file) return reply.code(400).send({ message: 'Selecciona un TXT o XML' }); const bytes = await file.toBuffer(); const rows = file.filename.toLowerCase().endsWith('.xml') ? [parseXml(bytes)] : parseTxt(bytes); const invalid = rows.find((row) => row.buyerRuc && row.buyerRuc !== cooperative.ruc && row.buyerRuc !== cooperative.ruc.slice(0, 10)); if (invalid) return reply.code(409).send({ message: `El receptor ${invalid.buyerRuc} no corresponde a la empresa ${cooperative.ruc}` }); let imported = 0; let duplicates = 0;
    for (const row of rows) try { await db.cooperativeExpense.create({ data: { cooperativeId: id, accessKey: row.accessKey, issuerRuc: row.issuerRuc, issuerName: row.issuerName, documentNumber: row.documentNumber || row.accessKey, issuedAt: row.issuedAt, subtotalCents: row.subtotal, vatCents: row.vat, totalCents: row.total, description: row.description, xml: new Uint8Array(row.raw), sha256: crypto.createHash('sha256').update(row.accessKey).digest('hex') } }); imported += 1; } catch (error) { if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') { duplicates += 1; continue; } throw error; }
    return reply.code(201).send({ imported, duplicates, total: rows.length });
  });

  app.post('/cooperatives/:id/invoices/import', async (req, reply) => {
    const { id } = req.params as { id: string }; await assertCooperativeAccess(userOf(req), id); const cooperative = await db.cooperative.findUniqueOrThrow({ where: { id } }); const file = await req.file(); if (!file) return reply.code(400).send({ message: 'Selecciona un TXT o XML' }); const bytes = await file.toBuffer(); const rows = file.filename.toLowerCase().endsWith('.xml') ? [parseXml(bytes)] : parseTxt(bytes); const invalid = rows.find((row) => row.issuerRuc !== cooperative.ruc); if (invalid) return reply.code(409).send({ message: `El emisor ${invalid.issuerRuc} no corresponde a la empresa ${cooperative.ruc}` }); let imported = 0; let duplicates = 0;
    for (const row of rows) { const [establishment = cooperative.establishment, emissionPoint = cooperative.emissionPoint, sequenceText = '0'] = row.documentNumber.split('-'); try { await db.cooperativeMemberInvoice.create({ data: { cooperativeId: id, idempotencyKey: `sri-company:${row.accessKey}`, environment: 'PRODUCTION', establishment, emissionPoint, sequence: Number(sequenceText), accessKey: row.accessKey, description: row.description, subtotalCents: row.subtotal, vatCents: row.vat, totalCents: row.total, status: 'AUTHORIZED', authorizedAt: row.issuedAt, authorizedXml: file.filename.toLowerCase().endsWith('.xml') ? new Uint8Array(row.raw) : null, sriResponse: { importedFrom: file.filename.toLowerCase().endsWith('.xml') ? 'SRI_ISSUED_XML' : 'SRI_ISSUED_REPORT' } } }); imported += 1; } catch (error) { if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') { duplicates += 1; continue; } throw error; } }
    return reply.code(201).send({ imported, duplicates, total: rows.length });
  });

  app.get('/cooperatives/:id/manual-template.xlsx', async (req, reply) => { const { id } = req.params as { id: string }; await assertCooperativeAccess(userOf(req), id); const cooperative = await db.cooperative.findUniqueOrThrow({ where: { id } }); const workbook = new ExcelJS.Workbook(); const sheet = workbook.addWorksheet('Facturas'); sheet.columns = [{ header: 'TIPO', key: 'type', width: 14 }, { header: 'FECHA_EMISION', key: 'date', width: 18 }, { header: 'NUMERO_COMPROBANTE', key: 'number', width: 26 }, { header: 'RUC_CONTRAPARTE', key: 'ruc', width: 20 }, { header: 'RAZON_SOCIAL', key: 'name', width: 38 }, { header: 'SUBTOTAL', key: 'subtotal', width: 14 }, { header: 'IVA', key: 'vat', width: 12 }, { header: 'TOTAL', key: 'total', width: 14 }, { header: 'OBSERVACION', key: 'note', width: 36 }]; sheet.getRow(1).font = { bold: true }; const output = await workbook.xlsx.writeBuffer(); return reply.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').header('Content-Disposition', `attachment; filename="plantilla-empresa-${cooperative.ruc}.xlsx"`).send(Buffer.from(output)); });

  app.post('/cooperatives/:id/invoice-rules', async (req, reply) => { const { id } = req.params as { id: string }; await assertCooperativeAccess(userOf(req), id); const data = companyRuleInput.parse(req.body); if (data.environment === 'PRODUCTION' && data.active && req.headers['x-confirm-production'] !== 'true') return reply.code(409).send({ message: 'Confirma que la programación emitirá facturas reales' }); const buyer = await resolveBuyer(id, data.buyerMode, data.buyerId); const rule = await db.cooperativeInvoiceRule.create({ data: { cooperativeId: id, memberId: buyer.memberId, customerId: buyer.customerId, buyerMode: data.buyerMode, weekdays: data.weekdays, localTime: data.localTime, timezone: 'America/Guayaquil', amountCents: data.subtotalCents, vatBps: data.vatBps, description: data.description, environment: data.environment, active: data.active, pausedAt: data.active ? null : new Date() } }); await audit(userOf(req).id, 'CREATE_COMPANY_INVOICE_RULE', 'CooperativeInvoiceRule', rule.id, data); return reply.code(201).send(rule); });
  app.put('/cooperatives/:id/invoice-rules/:ruleId', async (req, reply) => { const { id, ruleId } = req.params as { id: string; ruleId: string }; await assertCooperativeAccess(userOf(req), id); const data = companyRuleInput.parse(req.body); if (data.environment === 'PRODUCTION' && data.active && req.headers['x-confirm-production'] !== 'true') return reply.code(409).send({ message: 'Confirma que la programación emitirá facturas reales' }); await db.cooperativeInvoiceRule.findFirstOrThrow({ where: { id: ruleId, cooperativeId: id } }); const buyer = await resolveBuyer(id, data.buyerMode, data.buyerId); const rule = await db.cooperativeInvoiceRule.update({ where: { id: ruleId }, data: { memberId: buyer.memberId, customerId: buyer.customerId, buyerMode: data.buyerMode, weekdays: data.weekdays, localTime: data.localTime, amountCents: data.subtotalCents, vatBps: data.vatBps, description: data.description, environment: data.environment, active: data.active, pausedAt: data.active ? null : new Date() } }); await audit(userOf(req).id, 'UPDATE_COMPANY_INVOICE_RULE', 'CooperativeInvoiceRule', rule.id, data); return rule; });
  app.patch('/cooperatives/:id/invoice-rules/:ruleId', async (req) => { const { id, ruleId } = req.params as { id: string; ruleId: string }; await assertCooperativeAccess(userOf(req), id); const { active } = z.object({ active: z.boolean() }).parse(req.body); return db.cooperativeInvoiceRule.update({ where: { id: ruleId, cooperativeId: id }, data: { active, pausedAt: active ? null : new Date() } }); });
  app.delete('/cooperatives/:id/invoice-rules/:ruleId', async (req, reply) => { const { id, ruleId } = req.params as { id: string; ruleId: string }; await assertCooperativeAccess(userOf(req), id); await db.cooperativeInvoiceRule.delete({ where: { id: ruleId, cooperativeId: id } }); return reply.code(204).send(); });
}
