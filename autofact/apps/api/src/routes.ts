import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { Prisma } from '@prisma/client';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import ExcelJS from 'exceljs';
import { DateTime } from 'luxon';
import { config } from './config.js';
import { allowedCooperatives, assertCooperativeAccess, audit, db, encrypt, userOf, validEcuadorRuc } from './lib.js';
import { pdfGenerator, sriProvider, taxpayerProvider, xmlGenerator } from './sri.js';
import { assertCertificateUsable, inspectPkcs12 } from './certificates.js';
import { authorizeExistingInvoice, issueDirectToSri } from './sri-direct.js';
import { readArtifact, storeArtifact } from './artifacts.js';
import { generateExpensePdf, generateFinancialReportPdf, generateImportedInvoicePdf, generateRidePdf } from './ride.js';
import { notifyAlertByEmail, notifyAuthorizedInvoice, sendTestNotification } from './notifications.js';
import { publicNotificationSettings, saveNotificationSettings } from './notification-settings.js';
import { registerSriDownloaderRoutes } from './sri-downloader.js';
import { issueCooperativeInvoice, registerCooperativeControlRoutes } from './cooperative-control.js';
import { mirrorAuthorizedMemberInvoice } from './member-purchase.js';
import { registerMobileRoutes } from './mobile.js';
import { generateFinancialExcel } from './financial-excel.js';

const cooperativeInput = z.object({ ruc: z.string(), legalName: z.string().min(2), email: z.string().email(), address: z.string().optional(), defaultDescription: z.string().min(2), defaultVatBps: z.number().int().min(0).max(10000).default(0), category: z.enum(['A','B','C']).default('A') });
const adultRefundInput = z.object({ identification: z.string().trim().regex(/^\d{10}(?:\d{3})?$/), legalName: z.string().trim().min(2).max(160), email: z.string().trim().email(), address: z.string().trim().max(300).optional() });
const driverInput = z.object({ cooperativeId: z.string(), ruc: z.string(), legalName: z.string().min(2), tradeName: z.string().optional(), email: z.string().email().optional().or(z.literal('')), establishment: z.string().regex(/^\d{3}$/), emissionPoint: z.string().regex(/^\d{3}$/) });
const driverEmissionInput = z.object({
  establishment: z.string().regex(/^\d{3}$/),
  emissionPoint: z.string().regex(/^\d{3}$/),
  nextSequence: z.number().int().min(1),
  email: z.string().trim().email().optional(),
});
const billingRuleInput = z.object({
  weekdays: z.array(z.number().int().min(1).max(7)).min(1),
  localTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  amountCents: z.number().int().positive(),
  vatBps: z.union([z.literal(0), z.literal(1500)]),
  description: z.string().trim().min(2).max(300),
  environment: z.enum(['TESTING', 'PRODUCTION']).default('TESTING'),
  buyerMode: z.enum(['COOPERATIVE', 'FINAL_CONSUMER']).default('COOPERATIVE'),
  repeatWeekly: z.boolean().default(true),
  active: z.boolean().default(false),
});

function xmlValue(xml: string, tag: string) {
  const match = xml.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i'));
  return match?.[1]?.replace(/<!\[CDATA\[|\]\]>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').trim();
}
function moneyCents(value: string | undefined) { const amount = Number(value); if (!Number.isFinite(amount) || amount < 0) throw Object.assign(new Error('El XML contiene valores monetarios inválidos'), { statusCode: 400 }); return Math.round(amount * 100); }
function parseExpenseXml(bytes: Buffer) {
  const xml = bytes.toString('utf8').replace(/^\uFEFF/, '');
  if (!/<(?:factura|comprobante)[\s>]/i.test(xml)) throw Object.assign(new Error('El archivo no contiene una factura XML'), { statusCode: 400 });
  const buyerRuc = xmlValue(xml, 'identificacionComprador');
  const buyerName = xmlValue(xml, 'razonSocialComprador');
  const issuerRuc = xmlValue(xml, 'ruc');
  const issuerName = xmlValue(xml, 'razonSocial');
  const accessKey = xmlValue(xml, 'claveAcceso') || xmlValue(xml, 'numeroAutorizacion');
  const dateText = xmlValue(xml, 'fechaEmision');
  const total = moneyCents(xmlValue(xml, 'importeTotal'));
  const subtotal = moneyCents(xmlValue(xml, 'totalSinImpuestos'));
  const vat = Math.max(0, total - subtotal);
  if (!buyerRuc || !issuerRuc || !issuerName || !accessKey || !dateText) throw Object.assign(new Error('El XML no contiene todos los datos obligatorios de una factura'), { statusCode: 400 });
  const parts = dateText.split('/').map(Number);
  const issuedAt = parts.length === 3 ? new Date(Date.UTC(parts[2], parts[1] - 1, parts[0], 12)) : new Date(dateText);
  if (Number.isNaN(issuedAt.getTime())) throw Object.assign(new Error('La fecha de emisión del XML no es válida'), { statusCode: 400 });
  const establishment = xmlValue(xml, 'estab') || '';
  const emissionPoint = xmlValue(xml, 'ptoEmi') || '';
  const sequence = xmlValue(xml, 'secuencial') || '';
  return {
    buyerRuc,
    buyerName,
    issuerRuc,
    issuerName,
    accessKey,
    issuedAt,
    subtotal,
    vat,
    total,
    establishment,
    emissionPoint,
    sequence,
    documentNumber: [establishment, emissionPoint, sequence].filter(Boolean).join('-'),
    description: xmlValue(xml, 'descripcion'),
    rawXml: xml,
  };
}
function parseInvoiceXml(bytes: Buffer) {
  const data = parseExpenseXml(bytes);
  return {
    driverRuc: data.issuerRuc,
    cooperativeRuc: data.buyerRuc,
    customerRuc: data.buyerRuc,
    customerName: data.buyerName,
    accessKey: data.accessKey,
    issuedAt: data.issuedAt,
    subtotal: data.subtotal,
    vat: data.vat,
    total: data.total,
    establishment: data.establishment,
    emissionPoint: data.emissionPoint,
    sequence: data.sequence,
    documentNumber: data.documentNumber,
    description: data.description,
    rawXml: data.rawXml,
  };
}
function parseSriExpenseReport(bytes: Buffer) {
  const hasUtf16Bom = bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe;
  const looksUtf16 = hasUtf16Bom || bytes.subarray(0, Math.min(bytes.length, 200)).filter((value) => value === 0).length > 20;
  const text = (looksUtf16 ? new TextDecoder('utf-16le').decode(bytes) : new TextDecoder('utf-8').decode(bytes)).replace(/^\uFEFF/, '').replace(/\r/g, '');
  const lines = text.split('\n').filter((line) => line.trim());
  if (lines.length < 2) throw Object.assign(new Error('El reporte TXT no contiene comprobantes'), { statusCode: 400 });
  const candidates = ['\t', ';', '|', ','];
  const delimiter = candidates.sort((a, b) => lines[0].split(b).length - lines[0].split(a).length)[0];
  const normalize = (value: string) => value.replace(/^"|"$/g, '').trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '');
  const aliases: Record<string, string> = { RUC_DEL_EMISOR: 'RUC_EMISOR', RUC_CEDULA_PASAPORTE_RECEPTOR: 'IDENTIFICACION_RECEPTOR', IDENTIFICACION_DEL_RECEPTOR: 'IDENTIFICACION_RECEPTOR', CLAVE_DE_ACCESO: 'CLAVE_ACCESO', CLAVE_DE_ACCESO_NRO_AUTORIZACION: 'CLAVE_ACCESO', FECHA_DE_EMISION: 'FECHA_EMISION', VALOR_SIN_IMPUESTO: 'VALOR_SIN_IMPUESTOS', VALOR_SIN_IMPUESTOS_TOTAL: 'VALOR_SIN_IMPUESTOS', IMPORTE_TOTAL_FACTURA: 'IMPORTE_TOTAL', VALOR_TOTAL: 'IMPORTE_TOTAL', TOTAL: 'IMPORTE_TOTAL', NUMERO_COMPROBANTE: 'SERIE_COMPROBANTE', COMPROBANTE: 'TIPO_COMPROBANTE', RAZON_SOCIAL: 'RAZON_SOCIAL_RECEPTOR' };
  const headers = lines[0].split(delimiter).map((value) => { const normalized = normalize(value); return aliases[normalized] || normalized; });
  const required = ['CLAVE_ACCESO', 'FECHA_EMISION', 'IMPORTE_TOTAL'];
  const missing = required.filter((name) => !headers.includes(name));
  if (missing.length) throw Object.assign(new Error(`El TXT no tiene el formato esperado. Faltan: ${missing.join(', ')}. Columnas recibidas: ${headers.slice(0, 12).join(', ')}`), { statusCode: 400 });
  const index = Object.fromEntries(headers.map((name, position) => [name, position]));
  return lines.slice(1).map((line, rowIndex) => {
    const columns = line.split(delimiter); const value = (name: string) => (columns[index[name]] || '').replace(/^"|"$/g, '').trim();
    const parts = value('FECHA_EMISION').split('/').map(Number); const issuedAt = new Date(Date.UTC(parts[2], parts[1] - 1, parts[0], 12));
    if (Number.isNaN(issuedAt.getTime())) throw Object.assign(new Error(`Fecha inválida en la fila ${rowIndex + 2}`), { statusCode: 400 });
    const accessKey = value('CLAVE_ACCESO'); if (!accessKey) throw Object.assign(new Error(`Falta la clave de acceso en la fila ${rowIndex + 2}`), { statusCode: 400 });
    const issuerRuc = value('RUC_EMISOR') || accessKey.slice(10, 23);
    const total = moneyCents(value('IMPORTE_TOTAL'));
    const hasSubtotal = value('VALOR_SIN_IMPUESTOS') !== '';
    const subtotal = hasSubtotal ? moneyCents(value('VALOR_SIN_IMPUESTOS')) : total;
    const vat = value('IVA') !== '' ? moneyCents(value('IVA')) : Math.max(0, total - subtotal);
    return { buyerRuc: value('IDENTIFICACION_RECEPTOR') || value('RUC_RECEPTOR') || value('IDENTIFICACION_COMPRADOR'), issuerRuc, issuerName: value('RAZON_SOCIAL_EMISOR') || value('RAZON_SOCIAL_RECEPTOR') || 'Emisor', accessKey, issuedAt, subtotal, vat, total, documentNumber: value('SERIE_COMPROBANTE'), description: value('TIPO_COMPROBANTE') || 'Factura' };
  });
}

export async function routes(app: FastifyInstance) {
  const requireAdultRefundFeature = () => {
    if (!config.ENABLE_VAT_REFUND_ADULTS) throw Object.assign(new Error('El módulo Devolución de IVA · Adulto mayor está deshabilitado'), { statusCode: 404 });
  };
  app.get('/features', async () => ({ vatRefundAdults: config.ENABLE_VAT_REFUND_ADULTS }));
  app.post('/taxpayers/lookup', async (req) => {
    const { identification } = z.object({ identification: z.string().trim().regex(/^\d{10}(?:\d{3})?$/) }).parse(req.body);
    return taxpayerProvider.lookup(identification);
  });
  app.get('/vat-refund-adults', async (req) => {
    requireAdultRefundFeature();
    const ids = await allowedCooperatives(userOf(req));
    return db.cooperative.findMany({ where: { category: 'C', deletedAt: null, ...(ids ? { id: { in: ids } } : {}) }, include: { _count: { select: { expenses: true } } }, orderBy: { legalName: 'asc' } });
  });
  app.post('/vat-refund-adults', async (req, reply) => {
    requireAdultRefundFeature();
    if (userOf(req).role !== 'ADMIN') return reply.code(403).send({ message: 'Solo administración puede registrar beneficiarios' });
    const body = adultRefundInput.parse(req.body);
    const ruc = body.identification.length === 10 ? `${body.identification}001` : body.identification;
    if (!validEcuadorRuc(ruc)) return reply.code(400).send({ message: 'La identificación ecuatoriana no es válida' });
    try {
      const item = await db.cooperative.create({ data: { ruc, legalName: body.legalName, email: body.email, address: body.address || null, defaultDescription: 'Devolución de IVA · Adulto mayor', defaultVatBps: 0, category: 'C', status: 'PENDING' } });
      await audit(userOf(req).id, 'CREATE_VAT_REFUND_ADULT', 'Cooperative', item.id, { identification: body.identification, legalName: body.legalName });
      return reply.code(201).send(item);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return reply.code(409).send({ message: 'Esta persona ya está registrada' });
      throw error;
    }
  });
  await registerSriDownloaderRoutes(app);
  await registerCooperativeControlRoutes(app);
  await registerMobileRoutes(app);
  app.post('/auth/login', { config: { public: true } }, async (req, reply) => {
    const body = z.object({ email: z.string().email().optional(), identifier: z.string().trim().regex(/^\d{10}(?:\d{3})?$/).optional(), password: z.string() }).refine((value) => value.email || value.identifier).parse(req.body);
    const user = body.identifier
      ? await db.user.findFirst({ where: { OR: [
          { role: 'MEMBER', driver: { ruc: body.identifier.length === 10 ? { startsWith: body.identifier } : body.identifier } },
          { role: 'OPERATOR', email: `${body.identifier}@company.local`, assignments: { some: { cooperative: { ruc: body.identifier } } } },
        ] } })
      : await db.user.findUnique({ where: { email: body.email!.toLowerCase() } });
    const now = new Date();
    const currentPasswordValid = user?.active ? await bcrypt.compare(body.password, user.passwordHash) : false;
    const pendingPasswordValid = user?.active && user.pendingPasswordHash && user.pendingPasswordExpiresAt && user.pendingPasswordExpiresAt > now
      ? await bcrypt.compare(body.password, user.pendingPasswordHash)
      : false;
    if (!user?.active || (user.lockedUntil && user.lockedUntil > now) || (!currentPasswordValid && !pendingPasswordValid)) {
      if (user) await db.user.update({ where: { id: user.id }, data: { failedLogins: { increment: 1 }, ...(user.failedLogins >= 4 ? { lockedUntil: new Date(Date.now() + 15 * 60_000) } : {}) } });
      return reply.code(401).send({ message: 'Credenciales inválidas o cuenta bloqueada' });
    }
    if (pendingPasswordValid) {
      await db.$transaction([
        db.user.update({ where: { id: user.id }, data: { passwordHash: user.pendingPasswordHash!, pendingPasswordHash: null, pendingPasswordExpiresAt: null, failedLogins: 0, lockedUntil: null } }),
        db.session.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: now } }),
      ]);
    } else {
      await db.user.update({ where: { id: user.id }, data: { failedLogins: 0, lockedUntil: null, ...(user.pendingPasswordExpiresAt && user.pendingPasswordExpiresAt <= now ? { pendingPasswordHash: null, pendingPasswordExpiresAt: null } : {}) } });
    }
    const token = await reply.jwtSign({ id: user.id, email: user.email, role: user.role, driverId: user.driverId }, { expiresIn: '8h' });
    await db.session.create({ data: { userId: user.id, tokenHash: crypto.createHash('sha256').update(token).digest('hex'), expiresAt: new Date(Date.now() + 8 * 3600_000) } });
    return { token, user: { id: user.id, email: user.email, name: user.name, role: user.role } };
  });
  app.post('/auth/logout', async (req) => {
    const token = req.headers.authorization?.replace('Bearer ', '') ?? '';
    await db.session.updateMany({ where: { tokenHash: crypto.createHash('sha256').update(token).digest('hex') }, data: { revokedAt: new Date() } });
    return { ok: true };
  });
  app.get('/me', async (req) => userOf(req));

  app.get('/drivers/:id/manual-template.xlsx', async (req, reply) => {
    const { id } = req.params as { id: string }; const driver = await db.driver.findUniqueOrThrow({ where: { id } }); await assertCooperativeAccess(userOf(req), driver.cooperativeId);
    const workbook = new ExcelJS.Workbook(); const sheet = workbook.addWorksheet('Facturas');
    sheet.columns = [
      { header: 'TIPO', key: 'type', width: 14 }, { header: 'FECHA_EMISION', key: 'date', width: 18 }, { header: 'NUMERO_COMPROBANTE', key: 'number', width: 26 }, { header: 'RUC_CONTRAPARTE', key: 'ruc', width: 20 }, { header: 'RAZON_SOCIAL', key: 'name', width: 38 }, { header: 'SUBTOTAL', key: 'subtotal', width: 14 }, { header: 'IVA', key: 'vat', width: 12 }, { header: 'TOTAL', key: 'total', width: 14 }, { header: 'OBSERVACION', key: 'note', width: 36 },
    ];
    sheet.addRow({ type: 'COMPRA', date: '01/08/2026', number: '001-001-000000123', ruc: '1790012345001', name: 'PROVEEDOR DE EJEMPLO S.A.', subtotal: 10, vat: 1.5, total: 11.5, note: 'Compra de ejemplo' });
    sheet.addRow({ type: 'VENTA', date: '02/08/2026', number: '002-003-000000001', ruc: '1790098765001', name: 'CLIENTE DE EJEMPLO S.A.', subtotal: 100, vat: 15, total: 115, note: 'Venta desde otro punto de emisión' });
    sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } }; sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF168A69' } }; sheet.views = [{ state: 'frozen', ySplit: 1 }];
    for (let row = 2; row <= 1000; row += 1) sheet.getCell(`A${row}`).dataValidation = { type: 'list', allowBlank: false, formulae: ['"COMPRA,VENTA"'] };
    const instructions = workbook.addWorksheet('Instrucciones'); instructions.getColumn(1).width = 110; ['Una fila representa una factura del conductor.', 'TIPO: use únicamente COMPRA o VENTA.', 'FECHA_EMISION: formato DD/MM/AAAA.', 'NUMERO_COMPROBANTE: formato 001-002-000000001. En ventas puede usar cualquier establecimiento y punto de emisión.', 'RUC_CONTRAPARTE: proveedor para COMPRA o cliente para VENTA.', 'SUBTOTAL + IVA debe ser igual a TOTAL.', 'No cambie los nombres de las columnas. Elimine las filas de ejemplo antes de cargar sus datos.'].forEach((text) => instructions.addRow([text]));
    const output = await workbook.xlsx.writeBuffer();
    return reply.header('content-type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').header('content-disposition', `attachment; filename="plantilla-facturas-${driver.ruc}.xlsx"`).send(Buffer.from(output));
  });

  app.post('/drivers/:id/manual-import', async (req, reply) => {
    const { id } = req.params as { id: string }; const driver = await db.driver.findUniqueOrThrow({ where: { id } }); await assertCooperativeAccess(userOf(req), driver.cooperativeId);
    const file = await req.file(); if (!file || !file.filename.toLowerCase().endsWith('.xlsx')) return reply.code(400).send({ message: 'Selecciona la plantilla Excel .xlsx' });
    const workbook = new ExcelJS.Workbook(); await workbook.xlsx.load(await file.toBuffer() as never); const sheet = workbook.getWorksheet('Facturas') || workbook.worksheets[0];
    if (!sheet) return reply.code(400).send({ message: 'El Excel no contiene la hoja Facturas' });
    const headers = new Map<string, number>(); sheet.getRow(1).eachCell((cell, column) => headers.set(String(cell.value || '').trim().toUpperCase(), column));
    const required = ['TIPO', 'FECHA_EMISION', 'NUMERO_COMPROBANTE', 'RUC_CONTRAPARTE', 'RAZON_SOCIAL', 'SUBTOTAL', 'IVA', 'TOTAL']; const missing = required.filter((name) => !headers.has(name));
    if (missing.length) return reply.code(400).send({ message: `Faltan columnas en el Excel: ${missing.join(', ')}` });
    const rows: Array<Record<string, string | number>> = []; sheet.eachRow((row, number) => { if (number === 1) return; const item: Record<string, string | number> = {}; for (const name of required.concat('OBSERVACION')) { const column = headers.get(name); if (column) item[name] = String(row.getCell(column).text || '').trim(); } if (item.TIPO) rows.push(item); });
    let purchases = 0; let sales = 0; let duplicates = 0;
    for (const [position, row] of rows.entries()) {
      const type = String(row.TIPO).toUpperCase(); if (!['COMPRA', 'VENTA'].includes(type)) return reply.code(400).send({ message: `Fila ${position + 2}: TIPO debe ser COMPRA o VENTA` });
      const number = String(row.NUMERO_COMPROBANTE); const match = number.match(/^(\d{3})-(\d{3})-(\d{1,9})$/); if (!match) return reply.code(400).send({ message: `Fila ${position + 2}: número de comprobante inválido` });
      const dateParts = String(row.FECHA_EMISION).split('/').map(Number); const issuedAt = new Date(Date.UTC(dateParts[2], dateParts[1] - 1, dateParts[0], 12)); if (Number.isNaN(issuedAt.getTime())) return reply.code(400).send({ message: `Fila ${position + 2}: fecha inválida` });
      const subtotal = moneyCents(String(row.SUBTOTAL)); const vat = moneyCents(String(row.IVA)); const total = moneyCents(String(row.TOTAL)); if (Math.abs(subtotal + vat - total) > 1) return reply.code(400).send({ message: `Fila ${position + 2}: SUBTOTAL + IVA no coincide con TOTAL` });
      const fingerprint = crypto.createHash('sha256').update(`${driver.id}|${type}|${number}|${issuedAt.toISOString()}|${total}`).digest('hex');
      try {
        if (type === 'COMPRA') { await db.expense.create({ data: { driverId: driver.id, accessKey: `MANUAL-${fingerprint}`, issuerRuc: String(row.RUC_CONTRAPARTE), issuerName: String(row.RAZON_SOCIAL), documentNumber: number, issuedAt, subtotalCents: subtotal, vatCents: vat, totalCents: total, description: String(row.OBSERVACION || 'Compra manual'), xml: Buffer.from(JSON.stringify(row)), sha256: fingerprint } }); purchases += 1; }
        else { await db.invoice.create({ data: { cooperativeId: driver.cooperativeId, driverId: driver.id, idempotencyKey: `manual:${fingerprint}`, environment: 'PRODUCTION', establishment: match[1], emissionPoint: match[2], sequence: Number(match[3]), description: String(row.OBSERVACION || `Venta a ${row.RAZON_SOCIAL}`), subtotalCents: subtotal, vatCents: vat, totalCents: total, status: 'AUTHORIZED', authorizedAt: issuedAt, sriResponse: { importedFrom: 'MANUAL_EXCEL', customerRuc: row.RUC_CONTRAPARTE, customerName: row.RAZON_SOCIAL } } }); sales += 1; }
      } catch (error) { if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') { duplicates += 1; continue; } throw error; }
    }
    await audit(userOf(req).id, 'IMPORT_MANUAL_EXCEL', 'Driver', driver.id, { purchases, sales, duplicates }); return reply.code(201).send({ purchases, sales, duplicates, total: rows.length });
  });

  app.get('/taxpayers/:ruc', async (req, reply) => {
    const { ruc } = req.params as { ruc: string };
    if (!validEcuadorRuc(ruc)) return reply.code(400).send({ message: 'RUC ecuatoriano inválido' });
    const result = await taxpayerProvider.lookup(ruc);
    await audit(userOf(req).id, 'LOOKUP', 'Taxpayer', ruc, { status: result.status, source: result.source });
    return result;
  });

  app.get('/cooperatives', async (req) => {
    const ids = await allowedCooperatives(userOf(req));
    const category = (req.query as { category?: string }).category;
    return db.cooperative.findMany({ where: { deletedAt: null, ...(ids ? { id: { in: ids } } : {}), ...(['A','B','C'].includes(category || '') ? { category } : {}) }, include: { rule: true, signatures: { select: { id: true, expiresAt: true, status: true }, orderBy: { createdAt: 'desc' }, take: 1 }, assignments: { where: { user: { role: 'OPERATOR', email: { endsWith: '@company.local' } } }, select: { user: { select: { id: true, active: true, pendingPasswordExpiresAt: true, updatedAt: true } } }, take: 1 }, _count: { select: { drivers: true } } }, orderBy: { legalName: 'asc' } });
  });
  app.post('/cooperatives', async (req, reply) => {
    if (userOf(req).role !== 'ADMIN') return reply.code(403).send({ message: 'Solo administración' });
    const data = cooperativeInput.parse(req.body);
    if (!validEcuadorRuc(data.ruc)) return reply.code(400).send({ message: 'RUC ecuatoriano inválido' });
    try {
      const item = await db.cooperative.create({ data });
      await audit(userOf(req).id, 'CREATE', 'Cooperative', item.id, item);
      return reply.code(201).send(item);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const existing = await db.cooperative.findUnique({ where: { ruc: data.ruc }, include: { rule: true, signatures: { select: { id: true, expiresAt: true, status: true }, take: 1 }, _count: { select: { drivers: true } } } });
        if (existing?.category === data.category) return reply.code(200).send(existing);
        return reply.code(409).send({ message: `${existing?.legalName || 'Esta cooperativa'} ya está registrada como Cooperativa ${existing?.category}. Un mismo RUC no puede duplicarse en A y B; debe cambiarse de categoría.` });
      }
      throw error;
    }
  });
  app.post('/cooperatives/:id/validate', async (req) => {
    const { id } = req.params as { id: string }; await assertCooperativeAccess(userOf(req), id);
    const current = await db.cooperative.findUniqueOrThrow({ where: { id } });
    const result = await taxpayerProvider.lookup(current.ruc);
    const item = await db.cooperative.update({ where: { id }, data: { legalName: result.legalName, address: result.address || current.address, email: result.email || current.email, status: result.active ? 'ACTIVE' : 'INACTIVE', validatedByMock: result.provider === 'mock', validationData: result as never } });
    await audit(userOf(req).id, 'VALIDATE', 'Cooperative', id, result);
    return item;
  });
  app.put('/cooperatives/:id/category', async (req) => {
    const { id } = req.params as { id: string }; await assertCooperativeAccess(userOf(req), id); const { category } = z.object({ category: z.enum(['A','B','C']) }).parse(req.body); if (category === 'C') requireAdultRefundFeature(); const updated = await db.cooperative.update({ where: { id }, data: { category } }); await audit(userOf(req).id, 'CHANGE_COOPERATIVE_CATEGORY', 'Cooperative', id, { category }); return updated;
  });
  app.put('/cooperatives/:id/emission-config', async (req) => {
    const { id } = req.params as { id: string }; await assertCooperativeAccess(userOf(req), id); const data = driverEmissionInput.parse(req.body);
    const latest = await db.cooperativeMemberInvoice.aggregate({ where: { cooperativeId: id, establishment: data.establishment, emissionPoint: data.emissionPoint }, _max: { sequence: true } });
    const minimum = (latest._max.sequence ?? 0) + 1;
    if (data.nextSequence < minimum) throw Object.assign(new Error(`El prÃ³ximo secuencial de la empresa no puede ser menor que ${String(minimum).padStart(9, '0')}`), { statusCode: 409 });
    return db.cooperative.update({ where: { id }, data });
  });
  app.post('/cooperatives/:id/signatures/validate', async (req, reply) => {
    const { id } = req.params as { id: string }; const cooperative = await db.cooperative.findUniqueOrThrow({ where: { id } }); await assertCooperativeAccess(userOf(req), id); const file = await req.file(); if (!file) return reply.code(400).send({ message: 'Selecciona la firma .p12 o .pfx' }); const fields = file.fields as Record<string, { value?: unknown } | undefined>; const password = String(fields.password?.value ?? ''); const details = inspectPkcs12(await file.toBuffer(), password); assertCertificateUsable(details, cooperative.ruc); return { valid: true, subject: details.subject, issuer: details.issuer, validFrom: details.validFrom, expiresAt: details.expiresAt, fingerprint: details.fingerprint };
  });
  app.post('/cooperatives/:id/signatures', async (req, reply) => {
    const { id } = req.params as { id: string }; const cooperative = await db.cooperative.findUniqueOrThrow({ where: { id } }); await assertCooperativeAccess(userOf(req), id); const file = await req.file(); if (!file) return reply.code(400).send({ message: 'Firma requerida' }); const bytes = await file.toBuffer(); const password = String((file.fields as Record<string, { value?: unknown } | undefined>).password?.value ?? ''); const details = inspectPkcs12(bytes, password); assertCertificateUsable(details, cooperative.ruc); const ef = encrypt(bytes), ep = encrypt(Buffer.from(password)); await db.cooperativeSignature.updateMany({ where: { cooperativeId: id, status: 'VALID' }, data: { status: 'REVOKED' } }); const signature = await db.cooperativeSignature.create({ data: { cooperativeId: id, encryptedFile: Uint8Array.from(ef.encrypted), encryptedPassword: Uint8Array.from(ep.encrypted), fileIv: Uint8Array.from(ef.iv), passwordIv: Uint8Array.from(ep.iv), validFrom: details.validFrom, expiresAt: details.expiresAt, subject: details.subject, issuer: details.issuer, serialNumber: details.serialNumber, fingerprint: details.fingerprint, status: 'VALID' } }); return reply.code(201).send({ id: signature.id, expiresAt: signature.expiresAt, status: signature.status });
  });
  app.post('/cooperatives/:id/invoices/member', async (req, reply) => {
    const { id } = req.params as { id: string }; const key = String(req.headers['idempotency-key'] || ''); if (!key) return reply.code(400).send({ message: 'Idempotency-Key requerido' });
    const body = z.object({ memberId: z.string(), description: z.string().min(2), subtotalCents: z.number().int().positive(), vatBps: z.union([z.literal(0), z.literal(1500)]), environment: z.enum(['TESTING','PRODUCTION']) }).parse(req.body); const cooperative = await db.cooperative.findUniqueOrThrow({ where: { id } }); await assertCooperativeAccess(userOf(req), id); if (cooperative.category !== 'B') return reply.code(409).send({ message: 'La emisión cooperativa → socio está disponible para Cooperativas B' });
    if (body.environment === 'PRODUCTION' && req.headers['x-confirm-production'] !== 'true') return reply.code(409).send({ message: 'Confirma expresamente la factura real de la Cooperativa B al socio' });
    return reply.code(201).send(await issueCooperativeInvoice({ cooperativeId: id, idempotencyKey: key, body: { buyerMode: 'MEMBER', buyerId: body.memberId, description: body.description, subtotalCents: body.subtotalCents, vatBps: body.vatBps, environment: body.environment } }));
  });
  app.put('/cooperatives/:id/billing-rule', async (req, reply) => {
    if (userOf(req).role !== 'ADMIN') return reply.code(403).send({ message: 'Solo administración puede modificar la facturación automática' });
    const { id } = req.params as { id: string };
    await assertCooperativeAccess(userOf(req), id);
    const data = billingRuleInput.parse(req.body);
    if (data.active && data.environment === 'PRODUCTION' && req.headers['x-confirm-production'] !== 'true') {
      return reply.code(409).send({ message: 'Confirma expresamente que esta programación emitirá facturas reales en producción' });
    }
    const cooperative = await db.cooperative.findUniqueOrThrow({ where: { id } });
    if (data.active && (cooperative.status !== 'ACTIVE' || cooperative.validatedByMock)) {
      return reply.code(409).send({ message: 'La cooperativa debe estar activa y validada en el SRI para activar la programación' });
    }
    const rule = await db.billingRule.upsert({
      where: { cooperativeId: id },
      create: { cooperativeId: id, ...data, timezone: 'America/Guayaquil', pausedAt: data.active ? null : new Date() },
      update: { ...data, timezone: 'America/Guayaquil', pausedAt: data.active ? null : new Date() },
    });
    await audit(userOf(req).id, data.active ? 'ACTIVATE_BILLING_RULE' : 'SAVE_PAUSED_BILLING_RULE', 'BillingRule', rule.id, { ...data, timezone: rule.timezone });
    return rule;
  });
  app.post('/cooperatives/:id/billing-rule/pause', async (req, reply) => {
    if (userOf(req).role !== 'ADMIN') return reply.code(403).send({ message: 'Solo administración' });
    const { id } = req.params as { id: string };
    await assertCooperativeAccess(userOf(req), id);
    const rule = await db.billingRule.findUnique({ where: { cooperativeId: id } });
    if (!rule) return reply.code(404).send({ message: 'Esta cooperativa no tiene una programación' });
    const updated = await db.billingRule.update({ where: { id: rule.id }, data: { active: false, pausedAt: new Date() } });
    await audit(userOf(req).id, 'PAUSE_BILLING_RULE', 'BillingRule', rule.id, { cooperativeId: id });
    return updated;
  });
  app.put('/drivers/:id/billing-rule', async (req, reply) => {
    if (userOf(req).role !== 'ADMIN') return reply.code(403).send({ message: 'Solo administración puede modificar la facturación automática' });
    const { id } = req.params as { id: string };
    const driver = await db.driver.findUniqueOrThrow({ where: { id } });
    await assertCooperativeAccess(userOf(req), driver.cooperativeId);
    const data = billingRuleInput.parse(req.body);
    if (data.active && data.environment === 'PRODUCTION' && req.headers['x-confirm-production'] !== 'true') return reply.code(409).send({ message: 'Confirma expresamente que esta programación emitirá facturas reales en producción' });
    if (data.active && (driver.status !== 'ACTIVE' || driver.validatedByMock)) return reply.code(409).send({ message: 'El socio debe estar activo y validado en el SRI para activar la programación' });
    const rule = await db.driverBillingRule.upsert({
      where: { driverId: id },
      create: { cooperativeId: driver.cooperativeId, driverId: id, ...data, timezone: 'America/Guayaquil', pausedAt: data.active ? null : new Date() },
      update: { ...data, timezone: 'America/Guayaquil', pausedAt: data.active ? null : new Date() },
    });
    await audit(userOf(req).id, data.active ? 'ACTIVATE_DRIVER_BILLING_RULE' : 'SAVE_PAUSED_DRIVER_BILLING_RULE', 'DriverBillingRule', rule.id, { driverId: id, ...data });
    return rule;
  });
  app.get('/drivers', async (req) => {
    const ids = await allowedCooperatives(userOf(req));
    const query = req.query as { cooperativeId?: string };
    const cooperativeId = typeof query.cooperativeId === 'string' ? query.cooperativeId : undefined;
    return db.driver.findMany({
      where: {
        deletedAt: null,
        ...(ids ? { cooperativeId: { in: ids } } : {}),
        ...(cooperativeId ? { cooperativeId } : {}),
      },
      include: {
        cooperative: { select: { legalName: true, ruc: true } },
        billingRule: true,
        mobileUser: { select: { id: true, active: true, pendingPasswordExpiresAt: true, updatedAt: true } },
        signatures: { select: { id: true, expiresAt: true, status: true }, orderBy: { createdAt: 'desc' }, take: 1 },
        invoices: { select: { sequence: true, establishment: true, emissionPoint: true, status: true, createdAt: true }, orderBy: { createdAt: 'desc' }, take: 1 },
      },
      orderBy: { legalName: 'asc' },
    });
  });
  app.get('/expenses', async (req) => {
    const ids = await allowedCooperatives(userOf(req));
    return db.expense.findMany({ where: ids ? { driver: { cooperativeId: { in: ids } } } : {}, include: { driver: { select: { legalName: true, ruc: true }, }, }, orderBy: { issuedAt: 'desc' } });
  });
  app.get('/drivers/:id/tax-control', async (req) => {
    const { id } = req.params as { id: string }; const driver = await db.driver.findUniqueOrThrow({ where: { id }, include: { cooperative: { select: { id: true, legalName: true, ruc: true, defaultDescription: true, defaultVatBps: true } }, billingRule: true } }); await assertCooperativeAccess(userOf(req), driver.cooperativeId);
    const [expenses, invoices] = await Promise.all([
      db.expense.findMany({
        where: { driverId: id },
        select: { id: true, driverId: true, accessKey: true, issuerRuc: true, issuerName: true, documentNumber: true, issuedAt: true, subtotalCents: true, vatCents: true, totalCents: true, description: true, sha256: true, createdAt: true },
        orderBy: { issuedAt: 'desc' },
      }),
      db.invoice.findMany({ where: { driverId: id }, include: { artifacts: { select: { kind: true } } }, orderBy: { createdAt: 'desc' } }),
    ]);
    return { driver, expenses: expenses.map((row) => ({ ...row, hasXml: true })), invoices };
  });
  app.get('/drivers/:id/financial-report.pdf', async (req, reply) => { const { id }=req.params as {id:string}; const driver=await db.driver.findUniqueOrThrow({where:{id},include:{cooperative:{select:{legalName:true}}}}); await assertCooperativeAccess(userOf(req),driver.cooperativeId); const [expenses,invoices]=await Promise.all([db.expense.findMany({where:{driverId:id}}),db.invoice.findMany({where:{driverId:id,environment:'PRODUCTION'}})]); const pdf=await generateFinancialReportPdf({driver,expenses,invoices}); return reply.header('Content-Type','application/pdf').header('Content-Disposition',`attachment; filename="resumen-financiero-${driver.ruc}.pdf"`).send(pdf); });
  app.get('/drivers/:id/financial-report.xlsx', async (req, reply) => {
    const { id } = req.params as { id: string };
    const driver = await db.driver.findUniqueOrThrow({ where: { id } });
    await assertCooperativeAccess(userOf(req), driver.cooperativeId);
    const requestedYear = Number((req.query as { year?: string }).year || new Date().getFullYear());
    const year = Number.isInteger(requestedYear) && requestedYear >= 2000 && requestedYear <= 2200 ? requestedYear : new Date().getFullYear();
    const requestedMonth = Number((req.query as { month?: string }).month || 0);
    const month = Number.isInteger(requestedMonth) && requestedMonth >= 1 && requestedMonth <= 12 ? requestedMonth : undefined;
    const [expenses, invoices] = await Promise.all([
      db.expense.findMany({ where: { driverId: id }, orderBy: { issuedAt: 'asc' } }),
      db.invoice.findMany({ where: { driverId: id, environment: 'PRODUCTION', status: 'AUTHORIZED' }, orderBy: [{ authorizedAt: 'asc' }, { createdAt: 'asc' }] }),
    ]);
    const belongsToPeriod = (date: Date) => date.getFullYear() === year && (!month || date.getMonth() === month - 1);
    const buyerData = (row: typeof invoices[number]) => row.sriResponse && typeof row.sriResponse === 'object' && !Array.isArray(row.sriResponse) ? row.sriResponse as Record<string, unknown> : {};
    const output = await generateFinancialExcel({
      entityName: driver.legalName,
      identification: driver.ruc,
      year,
      month,
      sales: invoices.filter((row) => belongsToPeriod(row.authorizedAt || row.createdAt)).map((row) => {
        const detail = buyerData(row);
        return {
          date: row.authorizedAt || row.createdAt,
          name: String(detail.customerName || detail.buyerName || detail.razonSocialComprador || 'Cliente no identificado'),
          identification: String(detail.customerRuc || detail.buyerRuc || detail.identificacionComprador || ''),
          documentNumber: `${row.establishment}-${row.emissionPoint}-${String(row.sequence).padStart(9, '0')}`,
          accessKey: row.accessKey,
          description: row.description,
          subtotalCents: row.subtotalCents,
          vatCents: row.vatCents,
          totalCents: row.totalCents,
          status: 'AUTORIZADA',
        };
      }),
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
    return reply.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').header('Content-Disposition', `attachment; filename="control-tributario-${driver.ruc}-${period}.xlsx"`).send(output);
  });
  app.get('/drivers/:id/expenses/:expenseId/pdf', async (req, reply) => { const { id, expenseId } = req.params as { id: string; expenseId: string }; const driver = await db.driver.findUniqueOrThrow({ where: { id } }); await assertCooperativeAccess(userOf(req), driver.cooperativeId); const expense = await db.expense.findFirstOrThrow({ where: { id: expenseId, driverId: id } }); const pdf = await generateExpensePdf({ company: driver, expense }); return reply.header('Content-Type', 'application/pdf').header('Content-Disposition', `attachment; filename="compra-${expense.documentNumber || expense.accessKey}.pdf"`).send(pdf); });
  app.post('/expenses/xml', async (req, reply) => {
    let driverId = '';
    let bytes: Uint8Array<ArrayBuffer> | undefined;
    let filename = '';
    for await (const part of req.parts()) {
      if (part.type === 'file') {
        filename = part.filename;
        bytes = Uint8Array.from(await part.toBuffer());
      } else if (part.fieldname === 'driverId') {
        driverId = String(part.value);
      }
    }
    if (!driverId || !bytes) return reply.code(400).send({ message: 'Selecciona un conductor y un archivo XML' });
    const extension = filename.toLowerCase().split('.').pop();
    if (!['xml', 'txt'].includes(extension || '')) return reply.code(400).send({ message: 'Solo se permiten reportes TXT del SRI o facturas XML' });
    const driver = await db.driver.findUniqueOrThrow({ where: { id: driverId } });
    await assertCooperativeAccess(userOf(req), driver.cooperativeId);
    const parsedRows = extension === 'txt' ? parseSriExpenseReport(Buffer.from(bytes)) : [parseExpenseXml(Buffer.from(bytes))];
    const invalid = parsedRows.find((row) => row.buyerRuc !== driver.ruc && row.buyerRuc !== driver.ruc.slice(0, 10));
    if (invalid) return reply.code(409).send({ message: `Este no parece ser el reporte de compras recibidas del conductor: figura el receptor ${invalid.buyerRuc} en lugar de ${driver.ruc}. Si el conductor es el emisor y los receptores son sus clientes, cárgalo en “Ventas emitidas”.` });
    let imported = 0;
    let duplicates = 0;
    for (const parsed of parsedRows) {
      try {
        const data: any = {
          driverId,
          accessKey: parsed.accessKey,
          issuerRuc: parsed.issuerRuc,
          issuerName: parsed.issuerName,
          documentNumber: parsed.documentNumber,
          issuedAt: parsed.issuedAt,
          subtotalCents: parsed.subtotal,
          vatCents: parsed.vat,
          totalCents: parsed.total,
          description: parsed.description,
          xml: bytes,
          sha256: crypto.createHash('sha256').update(parsed.accessKey).digest('hex'),
        };
        if (extension === 'xml' && 'establishment' in parsed) {
          data.establishment = parsed.establishment;
          data.emissionPoint = parsed.emissionPoint;
          data.sequence = parsed.sequence;
        }
        const item = await db.expense.create({ data });
        imported += 1;
        await audit(userOf(req).id, 'UPLOAD_EXPENSE_REPORT', 'Expense', item.id, { accessKey: item.accessKey, driverId, totalCents: item.totalCents });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
          duplicates += 1;
          continue;
        }
        throw error;
      }
    }
    return reply.code(201).send({ imported, duplicates, total: parsedRows.length });
  });

  app.post('/drivers/:id/invoices/report', async (req, reply) => {
    const { id } = req.params as { id: string };
    const driver = await db.driver.findUniqueOrThrow({ where: { id } });
    await assertCooperativeAccess(userOf(req), driver.cooperativeId);
    const file = await req.file();
    if (!file) return reply.code(400).send({ message: 'Selecciona un reporte TXT o una factura XML emitida' });
    const extension = file.filename.toLowerCase().split('.').pop();
    if (!['txt', 'xml'].includes(extension ?? '')) return reply.code(400).send({ message: 'Solo se permiten reportes TXT o facturas XML' });
    const bytes = await file.toBuffer();
    const contentLooksXml = /<(?:\?xml[\s\S]*?)?factura[\s>]/i.test(bytes.toString('utf8').trimStart());
    const isXml = extension === 'xml' || contentLooksXml;
    const rows = isXml ? [parseInvoiceXml(bytes)] : parseSriExpenseReport(bytes);
    const invalid = rows.find((row) => ('issuerRuc' in row ? row.issuerRuc : row.driverRuc) !== driver.ruc);
    if (invalid) return reply.code(409).send({ message: `El archivo contiene una factura del emisor ${'issuerRuc' in invalid ? invalid.issuerRuc : invalid.driverRuc}, no del conductor (${driver.ruc})` });
    let imported = 0; let duplicates = 0;
    for (const row of rows) {
      const [establishment = driver.establishment, emissionPoint = driver.emissionPoint, sequenceText = '0'] = row.documentNumber.split('-');
      const rawXml = 'rawXml' in row ? row.rawXml : '';
      const environment = isXml ? (xmlValue(rawXml, 'ambiente') === '2' ? 'PRODUCTION' : 'TESTING') : 'PRODUCTION';
      const authorizationState = (xmlValue(rawXml, 'estado') || '').toUpperCase();
      let authorization: any = null;
      if (isXml && !['AUTORIZADO', 'AUTHORIZED'].includes(authorizationState)) {
        try { authorization = await authorizeExistingInvoice(row.accessKey, environment === 'PRODUCTION' ? 'production' : 'testing'); }
        catch (error) { app.log.warn({ err: error, accessKey: row.accessKey }, 'could not verify imported XML authorization'); }
      }
      const verifiedState = String(authorization?.estadoAutorizacion || authorization?.estado || authorizationState).toUpperCase();
      const status = isXml && !['AUTORIZADO', 'AUTHORIZED'].includes(verifiedState) ? 'PENDING' : 'AUTHORIZED';
      try {
        await db.invoice.create({ data: { cooperativeId: driver.cooperativeId, driverId: driver.id, idempotencyKey: `sri-report:${row.accessKey}`, environment, establishment, emissionPoint, sequence: Number(sequenceText), accessKey: row.accessKey, description: row.description || 'Factura importada del SRI', subtotalCents: row.subtotal, vatCents: row.vat, totalCents: row.total, status, authorizedAt: status === 'AUTHORIZED' ? row.issuedAt : null, sriResponse: { importedFrom: isXml ? 'SRI_ISSUED_XML' : 'SRI_ISSUED_REPORT', issuedAt: row.issuedAt, ...('customerRuc' in row ? { customerRuc: row.customerRuc, customerName: row.customerName } : {}), ...(authorization ? { authorization } : {}) } } });
        imported += 1;
      } catch (error) { if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') { duplicates += 1; continue; } throw error; }
    }
    await audit(userOf(req).id, 'IMPORT_ISSUED_REPORT', 'Driver', driver.id, { imported, duplicates, total: rows.length });
    return reply.code(201).send({ imported, duplicates, total: rows.length });
  });

  app.post('/invoices/xml', async (req, reply) => {
    let bytes: Uint8Array<ArrayBuffer> | undefined;
    let filename = '';
    for await (const part of req.parts()) {
      if (part.type === 'file') {
        filename = part.filename;
        bytes = Uint8Array.from(await part.toBuffer());
      }
    }
    if (!bytes || !filename) return reply.code(400).send({ message: 'Selecciona un archivo XML de factura emitida' });
    const extension = filename.toLowerCase().split('.').pop();
    if (extension !== 'xml') return reply.code(400).send({ message: 'Solo se permiten archivos XML' });
    const parsed = parseExpenseXml(Buffer.from(bytes));
    const driver = await db.driver.findUnique({ where: { ruc: parsed.issuerRuc }, include: { cooperative: true } });
    if (!driver) return reply.code(404).send({ message: 'No se encontró un conductor con ese RUC' });
    if (driver.cooperative.ruc !== parsed.buyerRuc) return reply.code(409).send({ message: 'El comprobante no corresponde a la cooperativa del conductor' });
    await assertCooperativeAccess(userOf(req), driver.cooperativeId);
    const environment = (() => {
      const envValue = xmlValue(parsed.rawXml, 'ambiente');
      if (envValue === '1') return 'TESTING';
      if (envValue === '2') return 'PRODUCTION';
      return 'TESTING';
    })();
    const status = (() => {
      const authState = (xmlValue(parsed.rawXml, 'estado') || '').toUpperCase();
      if (authState === 'AUTORIZADO' || authState === 'AUTHORIZED') return 'AUTHORIZED';
      return 'PENDING';
    })();
    const idempotencyKey = crypto.createHash('sha256').update(parsed.accessKey).digest('hex');
    try {
      const invoice = await db.invoice.create({
        data: {
          cooperativeId: driver.cooperativeId,
          driverId: driver.id,
          idempotencyKey,
          environment: environment as any,
          establishment: parsed.establishment || driver.establishment,
          emissionPoint: parsed.emissionPoint || driver.emissionPoint,
          sequence: Number(parsed.sequence) || 0,
          accessKey: parsed.accessKey,
          description: parsed.description || driver.cooperative.defaultDescription,
          subtotalCents: parsed.subtotal,
          vatCents: parsed.vat,
          totalCents: parsed.total,
          status: status as any,
          authorizedAt: status === 'AUTHORIZED' ? parsed.issuedAt : null,
          sriResponse: { importedFrom: 'SRI_ISSUED_XML', customerRuc: parsed.buyerRuc, customerName: parsed.buyerName },
        },
      });
      await audit(userOf(req).id, 'IMPORT_ISSUED_INVOICE', 'Invoice', invoice.id, { accessKey: invoice.accessKey, driverId: driver.id, cooperativeId: driver.cooperativeId });
      return reply.code(201).send({ imported: 1, duplicates: 0, invoice });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        return reply.code(409).send({ message: 'La factura ya está registrada' });
      }
      throw error;
    }
  });

  app.post('/drivers', async (req, reply) => {
    const data = driverInput.parse(req.body); await assertCooperativeAccess(userOf(req), data.cooperativeId);
    if (!validEcuadorRuc(data.ruc)) return reply.code(400).send({ message: 'RUC ecuatoriano inválido' });
    try {
      const item = await db.driver.create({ data }); await audit(userOf(req).id, 'CREATE', 'Driver', item.id, item); return reply.code(201).send(item);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return reply.code(409).send({ message: 'Ya existe un conductor registrado con este RUC' });
      throw error;
    }
  });
  app.post('/drivers/:id/validate', async (req) => {
    const { id } = req.params as { id: string }; const current = await db.driver.findUniqueOrThrow({ where: { id } }); await assertCooperativeAccess(userOf(req), current.cooperativeId);
    const result = await taxpayerProvider.lookup(current.ruc);
    const item = await db.driver.update({ where: { id }, data: { legalName: result.legalName, tradeName: result.tradeName || current.tradeName, email: result.email || current.email, status: result.active ? 'ACTIVE' : 'INACTIVE', validatedByMock: result.provider === 'mock', validationData: result as never } });
    await audit(userOf(req).id, 'VALIDATE', 'Driver', id, result); return item;
  });
  app.patch('/drivers/:id/billing-mode', async (req, reply) => {
    if (userOf(req).role !== 'ADMIN') return reply.code(403).send({ message: 'Solo administración puede cambiar el ambiente de facturación' });
    const { id } = req.params as { id: string };
    const { billingMode } = z.object({ billingMode: z.enum(['TESTING', 'PRODUCTION', 'INACTIVE']) }).parse(req.body);
    const driver = await db.driver.findUniqueOrThrow({ where: { id } });
    await assertCooperativeAccess(userOf(req), driver.cooperativeId);
    if (billingMode === 'PRODUCTION' && req.headers['x-confirm-production'] !== 'true') return reply.code(409).send({ message: 'Confirma expresamente la activación de facturación real en producción' });
    if (billingMode === 'PRODUCTION' && driver.validatedByMock) return reply.code(409).send({ message: 'El socio debe estar validado con datos reales antes de activar producción' });
    const updated = await db.driver.update({ where: { id }, data: { billingMode } });
    await audit(userOf(req).id, 'CHANGE_DRIVER_BILLING_MODE', 'Driver', id, { previous: driver.billingMode, billingMode });
    return updated;
  });
  app.put('/drivers/:id/emission-config', async (req, reply) => {
    if (userOf(req).role !== 'ADMIN') return reply.code(403).send({ message: 'Solo administración puede modificar los secuenciales' });
    const { id } = req.params as { id: string };
    const data = driverEmissionInput.parse(req.body);
    const driver = await db.driver.findUniqueOrThrow({ where: { id } });
    await assertCooperativeAccess(userOf(req), driver.cooperativeId);
    const latest = await db.invoice.aggregate({
      where: { driverId: id, establishment: data.establishment, emissionPoint: data.emissionPoint },
      _max: { sequence: true },
    });
    const minimum = (latest._max.sequence ?? 0) + 1;
    if (data.nextSequence < minimum) {
      return reply.code(409).send({ message: `El próximo secuencial no puede ser menor que ${String(minimum).padStart(9, '0')}; ya existen comprobantes en este establecimiento y punto de emisión` });
    }
    const updated = await db.driver.update({ where: { id }, data });
    await audit(userOf(req).id, 'UPDATE_EMISSION_CONFIG', 'Driver', id, { before: { establishment: driver.establishment, emissionPoint: driver.emissionPoint, nextSequence: driver.nextSequence }, after: data, lastLocalSequence: latest._max.sequence });
    return { ...updated, validation: { source: 'HISTORIAL_LOCAL_SRI', lastSequence: latest._max.sequence, minimumNextSequence: minimum } };
  });
  app.post('/drivers/:id/signatures/validate', async (req, reply) => {
    const { id } = req.params as { id: string };
    const driver = await db.driver.findUniqueOrThrow({ where: { id } });
    await assertCooperativeAccess(userOf(req), driver.cooperativeId);
    const file = await req.file();
    if (!file) return reply.code(400).send({ message: 'Selecciona un archivo .p12 o .pfx' });
    if (!/\.(p12|pfx)$/i.test(file.filename)) return reply.code(400).send({ message: 'El archivo debe tener extensión .p12 o .pfx' });
    const bytes = await file.toBuffer();
    const fields = file.fields as Record<string, { value?: unknown } | undefined>;
    const password = String(fields.password?.value ?? '');
    if (!password) return reply.code(400).send({ message: 'Ingresa la contraseña de la firma' });
    const details = inspectPkcs12(bytes, password);
    assertCertificateUsable(details, driver.ruc);
    await audit(userOf(req).id, 'VALIDATE_SIGNATURE', 'Driver', id, { fingerprint: details.fingerprint, subject: details.subject, expiresAt: details.expiresAt });
    return { valid: true, subject: details.subject, issuer: details.issuer, validFrom: details.validFrom, expiresAt: details.expiresAt, serialNumber: details.serialNumber, fingerprint: details.fingerprint };
  });
  app.post('/drivers/:id/signatures', async (req, reply) => {
    const { id } = req.params as { id: string }; const driver = await db.driver.findUniqueOrThrow({ where: { id } }); await assertCooperativeAccess(userOf(req), driver.cooperativeId);
    const file = await req.file(); if (!file) return reply.code(400).send({ message: 'Firma requerida' });
    const bytes = await file.toBuffer();
    const fields = file.fields as Record<string, { value?: unknown } | undefined>;
    const password = String(fields.password?.value ?? '');
    if (!password) return reply.code(400).send({ message: 'La contraseña es requerida' });
    const details = inspectPkcs12(bytes, password);
    assertCertificateUsable(details, driver.ruc);
    const ef = encrypt(bytes), ep = encrypt(Buffer.from(password));
    await db.electronicSignature.updateMany({ where: { driverId: id, status: 'VALID' }, data: { status: 'REVOKED' } });
    const sig = await db.electronicSignature.create({ data: { driverId: id, encryptedFile: Uint8Array.from(ef.encrypted), encryptedPassword: Uint8Array.from(ep.encrypted), fileIv: Uint8Array.from(ef.iv), passwordIv: Uint8Array.from(ep.iv), validFrom: details.validFrom, expiresAt: details.expiresAt, subject: details.subject, issuer: details.issuer, serialNumber: details.serialNumber, fingerprint: details.fingerprint, status: 'VALID' } });
    await audit(userOf(req).id, 'UPLOAD_SIGNATURE', 'Driver', id, { signatureId: sig.id, subject: details.subject, expiresAt: details.expiresAt });
    return reply.code(201).send({ id: sig.id, expiresAt: sig.expiresAt, status: sig.status, fingerprint: sig.fingerprint });
  });

  app.post('/invoices/manual', async (req, reply) => {
    const requestedEnvironment = (req.body as { environment?: string } | null)?.environment;
    const key = String(req.headers['idempotency-key'] ?? ''); if (!key) return reply.code(400).send({ message: 'Idempotency-Key requerido' });
    const existing = await db.invoice.findUnique({ where: { idempotencyKey: key } }); if (existing) return existing;
    const body = z.object({ driverId: z.string(), description: z.string().min(2), subtotalCents: z.number().int().positive(), vatBps: z.number().int().min(0).max(10000), environment: z.enum(['TESTING', 'PRODUCTION']).optional(), buyerMode: z.enum(['COOPERATIVE', 'FINAL_CONSUMER', 'CUSTOMER']).optional(), customerId: z.string().optional() }).parse(req.body);
    const driver = await db.driver.findUniqueOrThrow({ where: { id: body.driverId }, include: { cooperative: true, signatures: { where: { status: 'VALID', expiresAt: { gt: new Date() } }, take: 1 } } });
    const actor = userOf(req);
    if (actor.role === 'MEMBER') {
      if (actor.driverId !== driver.id) return reply.code(403).send({ message: 'Sin acceso a este socio' });
    } else await assertCooperativeAccess(actor, driver.cooperativeId);
    if (driver.billingMode === 'INACTIVE') return reply.code(409).send({ message: 'La facturación de este socio está inactiva' });
    const configuredEnvironment = driver.billingMode === 'PRODUCTION' ? 'PRODUCTION' : 'TESTING';
    if (requestedEnvironment && requestedEnvironment !== configuredEnvironment) return reply.code(409).send({ message: `El socio está configurado en modo ${configuredEnvironment === 'PRODUCTION' ? 'producción' : 'pruebas'}` });
    const invoiceEnvironment = configuredEnvironment === 'PRODUCTION' ? 'production' : 'testing';
    if (invoiceEnvironment === 'production' && req.headers['x-confirm-production'] !== 'true') return reply.code(409).send({ message: 'Debe confirmar expresamente la emisión tributaria en producción' });
    if (driver.status !== 'ACTIVE' || driver.signatures.length === 0) return reply.code(409).send({ message: 'Conductor o firma no habilitados' });
    if (invoiceEnvironment === 'production' && (driver.validatedByMock || driver.cooperative.validatedByMock)) return reply.code(409).send({ message: 'La validación simulada no permite facturar en producción' });
    const vatCents = Math.round(body.subtotalCents * body.vatBps / 10000);
    const invoice = await db.$transaction(async (tx) => {
      const fresh = await tx.driver.update({ where: { id: driver.id }, data: { nextSequence: { increment: 1 } } });
      return tx.invoice.create({ data: { cooperativeId: driver.cooperativeId, driverId: driver.id, idempotencyKey: key, environment: invoiceEnvironment === 'production' ? 'PRODUCTION' : 'TESTING', establishment: driver.establishment, emissionPoint: driver.emissionPoint, sequence: fresh.nextSequence - 1, description: body.description, subtotalCents: body.subtotalCents, vatCents, totalCents: body.subtotalCents + vatCents, status: 'PROCESSING' } });
    });
    const customer = body.buyerMode === 'CUSTOMER' && body.customerId
      ? await db.driverCustomer.findFirst({ where: { id: body.customerId, driverId: driver.id, active: true } })
      : null;
    if (body.buyerMode === 'CUSTOMER' && !customer) return reply.code(400).send({ message: 'Seleccione un cliente válido' });
    const buyer = body.buyerMode === 'FINAL_CONSUMER'
      ? { ...driver.cooperative, ruc: '9999999999999', legalName: 'CONSUMIDOR FINAL', address: 'ECUADOR', email: 'consumidor-final@example.local' }
      : customer ? { ...driver.cooperative, ruc: customer.identification, legalName: customer.legalName, address: customer.address, email: customer.email } : driver.cooperative;
    const input = { ruc: driver.ruc, buyerRuc: buyer.ruc, buyerName: buyer.legalName, establishment: driver.establishment, emissionPoint: driver.emissionPoint, sequence: invoice.sequence, description: body.description, subtotalCents: body.subtotalCents, vatCents };
    try {
      const result = config.SRI_PROVIDER === 'real'
        ? await issueDirectToSri({ driver, cooperative: buyer, signature: driver.signatures[0], sequence: invoice.sequence, description: body.description, subtotalCents: body.subtotalCents, vatCents, vatBps: body.vatBps, environment: invoiceEnvironment })
        : await (async () => { const xml = await xmlGenerator.generate(input); const mock = await sriProvider.submit(xml); await pdfGenerator.generate(input, mock.accessKey); return { accessKey: mock.accessKey, reception: mock.response, authorization: mock.kind === 'AUTHORIZED' ? { estadoAutorizacion: 'AUTORIZADO', simulado: true } : null }; })();
      const authorized = result.authorization?.estadoAutorizacion === 'AUTORIZADO';
      const received = result.reception?.estado === 'RECIBIDA';
      const status = authorized ? 'AUTHORIZED' : received ? 'PENDING' : 'REJECTED';
      const sriResponse = { reception: result.reception, authorization: result.authorization, ...('authorizationError' in result && result.authorizationError ? { authorizationError: result.authorizationError } : {}), buyerMode: body.buyerMode ?? 'COOPERATIVE', buyerRuc: buyer.ruc, buyerName: buyer.legalName, customerId: customer?.id, directSri: config.SRI_PROVIDER === 'real' };
      const updated = await db.invoice.update({ where: { id: invoice.id }, data: { accessKey: result.accessKey, sriResponse: sriResponse as never, status, authorizedAt: authorized ? new Date(result.authorization?.fechaAutorizacion ?? Date.now()) : null }, include: { driver: { select: { legalName: true } }, cooperative: { select: { legalName: true } } } });
      if (authorized) {
        const fullInvoice = await db.invoice.findUniqueOrThrow({ where: { id: invoice.id } });
        const comprobante = String(result.authorization?.comprobante || (result as any).signedXml || '');
        const authorizedXml = comprobante && result.authorization
          ? `<?xml version="1.0" encoding="UTF-8"?><autorizacion><estado>AUTORIZADO</estado><numeroAutorizacion>${String(result.authorization.numeroAutorizacion ?? result.accessKey)}</numeroAutorizacion><fechaAutorizacion>${new Date(result.authorization.fechaAutorizacion ?? Date.now()).toISOString()}</fechaAutorizacion><ambiente>${invoice.environment === 'PRODUCTION' ? 'PRODUCCIÓN' : 'PRUEBAS'}</ambiente><comprobante><![CDATA[${comprobante.replaceAll(']]>', ']]]]><![CDATA[>')}]]></comprobante></autorizacion>`
          : comprobante;
        if (authorizedXml) {
          const authorizedXmlBytes = Buffer.from(authorizedXml);
          await storeArtifact(invoice.id, 'AUTHORIZED_XML', authorizedXmlBytes);
          if (!customer && body.buyerMode !== 'FINAL_CONSUMER') await mirrorAuthorizedMemberInvoice(fullInvoice, driver, driver.cooperative, authorizedXmlBytes);
        }
        const ride = await generateRidePdf({ invoice: fullInvoice, driver, cooperative: buyer, authorization: result.authorization });
        await storeArtifact(invoice.id, 'RIDE_PDF', ride);
        await notifyAuthorizedInvoice(invoice.id, app.log).catch((emailError) => app.log.error({ err: emailError, invoiceId: invoice.id }, 'invoice notification failed unexpectedly'));
      }
      if (!authorized) await notifyAlertByEmail({ cooperativeId: driver.cooperativeId, driverId: driver.id, environment: invoice.environment, deduplicationKey: `sri-invoice:${invoice.id}`, title: 'Factura no autorizada', message: `La factura ${invoice.establishment}-${invoice.emissionPoint}-${String(invoice.sequence).padStart(9, '0')} quedó en estado ${status}.`, technicalDetail: sriResponse }, app.log).catch((alertError) => app.log.error({ err: alertError, invoiceId: invoice.id }, 'invoice alert failed unexpectedly'));
      await db.sriAttempt.create({ data: { invoiceId: invoice.id, attempt: 1, result: status, technicalDetail: sriResponse as never } }); await audit(userOf(req).id, 'ISSUE_MANUAL', 'Invoice', invoice.id, { status: updated.status, accessKey: result.accessKey, directSri: config.SRI_PROVIDER === 'real' }); return reply.code(201).send(updated);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Error';
      await db.invoice.update({ where: { id: invoice.id }, data: { status: 'PENDING' } }); await db.sriAttempt.create({ data: { invoiceId: invoice.id, attempt: 1, result: 'TRANSIENT', technicalDetail: { message } } });
      await notifyAlertByEmail({ cooperativeId: driver.cooperativeId, driverId: driver.id, environment: invoice.environment, deduplicationKey: `sri-invoice:${invoice.id}`, title: 'Error al procesar factura', message: `No se pudo completar la factura ${invoice.establishment}-${invoice.emissionPoint}-${String(invoice.sequence).padStart(9, '0')}.`, technicalDetail: { message } }, app.log).catch((alertError) => app.log.error({ err: alertError, invoiceId: invoice.id }, 'invoice error alert failed unexpectedly'));
      throw error;
    }
  });
  app.post('/invoices/:id/retry', async (req, reply) => {
    const { id } = req.params as { id: string };
    const invoice = await db.invoice.findUniqueOrThrow({ where: { id }, include: { cooperative: true, driver: { include: { signatures: { where: { status: 'VALID', expiresAt: { gt: new Date() } }, take: 1 } } }, attempts: true } });
    await assertCooperativeAccess(userOf(req), invoice.cooperativeId);
    if (!['PENDING', 'FAILED', 'BLOCKED', 'REJECTED'].includes(invoice.status)) return reply.code(409).send({ message: 'Esta factura no necesita un reintento' });
    if ((invoice.sriResponse as Record<string, unknown> | null)?.importedFrom) return reply.code(409).send({ message: 'Una factura importada no se puede reenviar al SRI' });
    if (invoice.environment === 'PRODUCTION' && req.headers['x-confirm-production'] !== 'true') return reply.code(409).send({ message: 'Confirma expresamente el reintento en producción' });
    if (invoice.driver.status !== 'ACTIVE' || !invoice.driver.signatures[0]) return reply.code(409).send({ message: 'El conductor o su firma electrónica no están habilitados' });
    if (invoice.environment === 'PRODUCTION' && (invoice.driver.validatedByMock || invoice.cooperative.validatedByMock)) return reply.code(409).send({ message: 'La validación simulada no permite facturar en producción' });

    const { sequence } = z.object({ sequence: z.number().int().min(1).max(999_999_999) }).parse(req.body);
    const sequenceChanged = sequence !== invoice.sequence;
    const environment = invoice.environment === 'PRODUCTION' ? 'production' : 'testing';
    const previous = (sequenceChanged ? {} : invoice.sriResponse ?? {}) as Record<string, any>;
    const attempt = invoice.attempts.length + 1;
    try {
      await db.$transaction(async (tx) => {
        await tx.invoice.update({ where: { id }, data: { sequence, status: 'PROCESSING', ...(sequenceChanged ? { accessKey: null, sriResponse: Prisma.JsonNull, emailSentAt: null, authorizedAt: null } : {}) } });
        if (sequence >= invoice.driver.nextSequence) await tx.driver.update({ where: { id: invoice.driverId }, data: { nextSequence: sequence + 1 } });
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return reply.code(409).send({ message: 'Ese número de factura ya está utilizado por este conductor' });
      throw error;
    }
    try {
      const result = previous.reception?.estado === 'RECIBIDA' && invoice.accessKey && !sequenceChanged
        ? { accessKey: invoice.accessKey, reception: previous.reception, authorization: await authorizeExistingInvoice(invoice.accessKey, environment) }
        : config.SRI_PROVIDER === 'real'
          ? await issueDirectToSri({ driver: invoice.driver, cooperative: invoice.cooperative, signature: invoice.driver.signatures[0], sequence, description: invoice.description, subtotalCents: invoice.subtotalCents, vatCents: invoice.vatCents, vatBps: invoice.subtotalCents ? Math.round(invoice.vatCents * 10000 / invoice.subtotalCents) : 0, environment })
          : await (async () => { const input = { ruc: invoice.driver.ruc, buyerRuc: invoice.cooperative.ruc, buyerName: invoice.cooperative.legalName, establishment: invoice.establishment, emissionPoint: invoice.emissionPoint, sequence, description: invoice.description, subtotalCents: invoice.subtotalCents, vatCents: invoice.vatCents }; const xml = await xmlGenerator.generate(input); const mock = await sriProvider.submit(xml); return { accessKey: mock.accessKey, reception: mock.response, authorization: mock.kind === 'AUTHORIZED' ? { estadoAutorizacion: 'AUTORIZADO', simulado: true } : null }; })();
      const authorized = result.authorization?.estadoAutorizacion === 'AUTORIZADO' || result.authorization?.estado === 'AUTORIZADO';
      const received = result.reception?.estado === 'RECIBIDA';
      const status = authorized ? 'AUTHORIZED' : received ? 'PENDING' : 'REJECTED';
      const sriResponse = { reception: result.reception, authorization: result.authorization, directSri: config.SRI_PROVIDER === 'real', retriedAt: new Date().toISOString() };
      const updated = await db.invoice.update({ where: { id }, data: { accessKey: result.accessKey, sriResponse: sriResponse as never, status, authorizedAt: authorized ? new Date(result.authorization?.fechaAutorizacion ?? Date.now()) : null } });
      if (authorized) {
        const comprobante = String(result.authorization?.comprobante || (result as any).signedXml || '');
        const authorizedXml = comprobante ? `<?xml version="1.0" encoding="UTF-8"?><autorizacion><estado>AUTORIZADO</estado><numeroAutorizacion>${String(result.authorization?.numeroAutorizacion ?? result.accessKey)}</numeroAutorizacion><fechaAutorizacion>${new Date(result.authorization?.fechaAutorizacion ?? Date.now()).toISOString()}</fechaAutorizacion><ambiente>${invoice.environment === 'PRODUCTION' ? 'PRODUCCIÓN' : 'PRUEBAS'}</ambiente><comprobante><![CDATA[${comprobante.replaceAll(']]>', ']]]]><![CDATA[>')}]]></comprobante></autorizacion>` : '';
        if (authorizedXml) {
          const authorizedXmlBytes = Buffer.from(authorizedXml);
          await storeArtifact(id, 'AUTHORIZED_XML', authorizedXmlBytes);
          await mirrorAuthorizedMemberInvoice(updated, invoice.driver, invoice.cooperative, authorizedXmlBytes);
        }
        const ride = await generateRidePdf({ invoice: updated, driver: invoice.driver, cooperative: invoice.cooperative, authorization: result.authorization });
        await storeArtifact(id, 'RIDE_PDF', ride);
        await notifyAuthorizedInvoice(id, app.log).catch((emailError) => app.log.error({ err: emailError, invoiceId: id }, 'retry invoice notification failed'));
        await db.alert.updateMany({ where: { deduplicationKey: `sri-invoice:${id}`, status: { not: 'CLOSED' } }, data: { status: 'CLOSED', closedAt: new Date(), resolutionNote: 'Factura autorizada después de reintentar' } });
      }
      await db.sriAttempt.create({ data: { invoiceId: id, attempt, result: status, technicalDetail: sriResponse as never } });
      await audit(userOf(req).id, 'RETRY', 'Invoice', id, { attempt, status, accessKey: result.accessKey, previousSequence: invoice.sequence, sequence });
      return updated;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Error';
      await db.invoice.update({ where: { id }, data: { status: 'PENDING' } });
      await db.sriAttempt.create({ data: { invoiceId: id, attempt, result: 'TRANSIENT', technicalDetail: { message } } });
      await notifyAlertByEmail({ cooperativeId: invoice.cooperativeId, driverId: invoice.driverId, environment: invoice.environment, deduplicationKey: `sri-invoice:${id}`, title: 'El reintento de factura falló', message: `El intento ${attempt} de la factura ${invoice.establishment}-${invoice.emissionPoint}-${String(sequence).padStart(9, '0')} no pudo completarse.`, technicalDetail: { message } }, app.log).catch((alertError) => app.log.error({ err: alertError, invoiceId: id }, 'retry alert failed'));
      throw error;
    }
  });
  app.get('/invoices', async (req) => { const ids = await allowedCooperatives(userOf(req)); return db.invoice.findMany({ where: ids ? { cooperativeId: { in: ids } } : {}, include: { driver: { select: { legalName: true } }, cooperative: { select: { legalName: true } }, artifacts: { select: { kind: true } } }, orderBy: { createdAt: 'desc' }, take: 500 }); });
  app.get('/invoices/:id/artifacts/:kind', async (req, reply) => {
    const { id, kind } = req.params as { id: string; kind: string };
    if (!['AUTHORIZED_XML', 'RIDE_PDF'].includes(kind)) return reply.code(404).send({ message: 'Documento no encontrado' });
    const invoice = await db.invoice.findUniqueOrThrow({ where: { id }, include: { driver: true } });
    await assertCooperativeAccess(userOf(req), invoice.cooperativeId);
    const artifact = await db.artifact.findFirst({ where: { invoiceId: id, kind } });
    if (!artifact) return reply.code(404).send({ message: 'Documento todavía no disponible' });
    const content = await readArtifact(artifact.storageKey);
    const number = `${invoice.establishment}-${invoice.emissionPoint}-${String(invoice.sequence).padStart(9, '0')}`;
    const isPdf = kind === 'RIDE_PDF';
    return reply.header('Content-Type', isPdf ? 'application/pdf' : 'application/xml; charset=utf-8').header('Content-Disposition', `attachment; filename="factura-${number}.${isPdf ? 'pdf' : 'xml'}"`).send(content);
  });
  app.get('/invoices/:id/imported-pdf', async (req, reply) => {
    const { id } = req.params as { id: string }; const invoice = await db.invoice.findUniqueOrThrow({ where: { id }, include: { driver: true } }); await assertCooperativeAccess(userOf(req), invoice.cooperativeId);
    const detail = (invoice.sriResponse ?? {}) as Record<string, unknown>; const importedFrom = String(detail.importedFrom || '');
    if (!importedFrom) return reply.code(409).send({ message: 'Este comprobante fue emitido por el sistema; utiliza su RIDE oficial' });
    const source = importedFrom === 'MANUAL_EXCEL' ? 'CARGA MANUAL EXCEL' : 'REPORTE IMPORTADO DEL SRI'; const pdf = await generateImportedInvoicePdf({ invoice, driver: invoice.driver, source }); const number = `${invoice.establishment}-${invoice.emissionPoint}-${String(invoice.sequence).padStart(9, '0')}`;
    return reply.header('Content-Type', 'application/pdf').header('Content-Disposition', `attachment; filename="registro-importado-${number}.pdf"`).send(pdf);
  });
  app.get('/alerts', async (req) => { const ids = await allowedCooperatives(userOf(req)); return db.alert.findMany({ where: ids ? { cooperativeId: { in: ids } } : {}, orderBy: { createdAt: 'desc' } }); });
  app.post('/alerts/:id/close', async (req) => { const { id } = req.params as { id: string }; const { note } = z.object({ note: z.string().min(3) }).parse(req.body); const a = await db.alert.findUniqueOrThrow({ where: { id } }); if (a.cooperativeId) await assertCooperativeAccess(userOf(req), a.cooperativeId); const result = await db.alert.update({ where: { id }, data: { status: 'CLOSED', resolutionNote: note, closedAt: new Date() } }); await audit(userOf(req).id, 'CLOSE', 'Alert', id, result, note); return result; });
  app.get('/notification-settings', async (req, reply) => userOf(req).role === 'ADMIN' ? publicNotificationSettings() : reply.code(403).send({ message: 'Solo administración puede configurar las notificaciones' }));
  app.put('/notification-settings', async (req, reply) => {
    if (userOf(req).role !== 'ADMIN') return reply.code(403).send({ message: 'Solo administración puede configurar las notificaciones' });
    const data = z.object({
      smtpHost: z.string().trim().min(3), smtpPort: z.number().int().min(1).max(65535), smtpSecure: z.boolean(),
      smtpUser: z.string().trim().email().optional().or(z.literal('')), smtpPassword: z.string().max(200).optional().or(z.literal('')),
      fromName: z.string().trim().min(2).max(100), fromEmail: z.string().trim().email().optional().or(z.literal('')),
      alertRecipients: z.array(z.string().email()).max(30), invoiceCopyRecipients: z.array(z.string().email()).max(30),
      sendInvoiceEmails: z.boolean(), sendAlertEmails: z.boolean(), notifyExecutionFailures: z.boolean(),
      notifySignatureExpiry: z.boolean(), signatureExpiryDays: z.number().int().min(1).max(365), includeTechnicalDetails: z.boolean(),
    }).parse(req.body);
    await saveNotificationSettings({ ...data, smtpUser: data.smtpUser || undefined, smtpPassword: data.smtpPassword || undefined, fromEmail: data.fromEmail || undefined });
    await audit(userOf(req).id, 'UPDATE_NOTIFICATION_SETTINGS', 'NotificationSetting', 'global', { ...data, smtpPassword: data.smtpPassword ? '[ACTUALIZADA]' : '[SIN CAMBIOS]' });
    return publicNotificationSettings();
  });
  app.post('/notification-settings/test', async (req, reply) => {
    if (userOf(req).role !== 'ADMIN') return reply.code(403).send({ message: 'Solo administración puede probar las notificaciones' });
    const { recipient } = z.object({ recipient: z.string().email().optional() }).parse(req.body ?? {});
    const result = await sendTestNotification(recipient);
    await audit(userOf(req).id, 'TEST_NOTIFICATION_SETTINGS', 'NotificationSetting', 'global', result);
    return result;
  });
  app.get('/dashboard', async (req) => {
    const ids = await allowedCooperatives(userOf(req)); const scope = ids ? { cooperativeId: { in: ids } } : {};
    const now = DateTime.now().setZone('America/Guayaquil');
    const monthStart = now.startOf('month');
    const nextMonth = monthStart.plus({ months: 1 });
    const historyStart = monthStart.minus({ months: 5 });
    const [cooperatives, drivers, invoices, alerts, signatures, rules, monthInvoices, historyInvoices] = await Promise.all([
      db.cooperative.count({ where: { deletedAt: null, ...(ids ? { id: { in: ids } } : {}) } }),
      db.driver.count({ where: { ...scope, status: 'ACTIVE' } }),
      db.invoice.groupBy({ by: ['status'], where: scope, _count: true }),
      db.alert.count({ where: { ...scope, status: { not: 'CLOSED' } } }),
      db.electronicSignature.count({ where: { expiresAt: { lte: new Date(Date.now() + 15 * 86400_000), gt: new Date() }, driver: scope } }),
      db.driverBillingRule.findMany({
        where: { active: true, repeatWeekly: true, driver: { status: 'ACTIVE', deletedAt: null, billingMode: { not: 'INACTIVE' } }, ...(ids ? { cooperativeId: { in: ids } } : {}) },
      }),
      db.invoice.aggregate({ where: { ...scope, status: 'AUTHORIZED', authorizedAt: { gte: monthStart.toUTC().toJSDate(), lt: nextMonth.toUTC().toJSDate() } }, _sum: { totalCents: true }, _count: true }),
      db.invoice.findMany({ where: { ...scope, status: 'AUTHORIZED', authorizedAt: { gte: historyStart.toUTC().toJSDate(), lt: nextMonth.toUTC().toJSDate() } }, select: { authorizedAt: true, totalCents: true } }),
    ]);
    let scheduledToday=0,scheduledWeek=0,scheduledMonth=0; for(const rule of rules){if(rule.weekdays.includes(now.weekday))scheduledToday+=1; for(let offset=0;offset<7;offset++)if(rule.weekdays.includes(now.plus({days:offset}).weekday))scheduledWeek+=1; for(let date=now.startOf('day');date.month===now.month;date=date.plus({days:1}))if(rule.weekdays.includes(date.weekday))scheduledMonth+=1;}
    const billingHistory = Array.from({ length: 6 }, (_, offset) => historyStart.plus({ months: offset })).map((month) => ({ month: month.toFormat('yyyy-LL'), label: month.setLocale('es').toFormat('LLL yy'), count: 0, totalCents: 0 }));
    for (const invoice of historyInvoices) { if (!invoice.authorizedAt) continue; const key = DateTime.fromJSDate(invoice.authorizedAt).setZone('America/Guayaquil').toFormat('yyyy-LL'); const bucket = billingHistory.find((item) => item.month === key); if (bucket) { bucket.count += 1; bucket.totalCents += invoice.totalCents; } }
    return { cooperatives, activeDrivers: drivers, invoices: Object.fromEntries(invoices.map((x) => [x.status, x._count])), openAlerts: alerts, expiringSignatures: signatures, scheduling:{today:scheduledToday,week:scheduledWeek,month:scheduledMonth,activeRules:rules.length},monthActivity:{count:monthInvoices._count,totalCents:monthInvoices._sum.totalCents??0},billingHistory };
  });
  app.get('/audit', async (req, reply) => userOf(req).role === 'ADMIN' ? db.auditLog.findMany({ orderBy: { createdAt: 'desc' }, take: 500 }) : reply.code(403).send({ message: 'Solo administración' }));
}
