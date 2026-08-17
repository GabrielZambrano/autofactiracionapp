import crypto from 'node:crypto';
import fs from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { config } from './config.js';
import { allowedCooperatives, assertCooperativeAccess, audit, db, userOf } from './lib.js';
import { storeArtifact } from './artifacts.js';
import { notificationSettings } from './notification-settings.js';
import { notifyAlertByEmail } from './notifications.js';

type PanelCompany = {
  id: string;
  code: string;
  name: string;
  ruc: string;
  username: string;
  enabled: boolean;
  credentials_key_version: number;
};

type PanelCredentialCheck = {
  id: string;
  ruc: string;
  username: string;
  status: 'PENDING' | 'PROCESSING' | 'VALID' | 'INVALID' | 'ERROR' | 'COMMITTED';
  result_code?: string | null;
  error_detail?: string | null;
  created_at?: string;
  started_at?: string | null;
  finished_at?: string | null;
  expires_at?: string;
};

type PanelReport = {
  id: string;
  company_id: string;
  access_key: string;
  document_type?: string;
  document_number?: string;
  issue_date?: string;
  supplier_ruc?: string;
  supplier_name?: string;
  buyer_id?: string;
  buyer_name?: string;
  subtotal?: string | number;
  tax?: string | number;
  total?: string | number;
  authorization_date?: string;
  document_direction?: 'RECEIVED' | 'ISSUED';
  /** El SRI no entrega el XML de comprobantes antiguos; entonces llega en falso. */
  has_xml?: boolean;
  has_ride?: boolean;
  invoice_data?: {
    ride?: {
      buyerId?: string | null;
      buyerName?: string | null;
      documentNumber?: string | null;
      detailText?: string | null;
    };
  };
};

function panelToken() {
  if (config.SRI_DOWNLOADER_ADMIN_TOKEN) return config.SRI_DOWNLOADER_ADMIN_TOKEN;
  return fs.readFileSync(config.SRI_DOWNLOADER_ADMIN_TOKEN_FILE, 'utf8').trim();
}

async function panelRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`${config.SRI_DOWNLOADER_URL}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${panelToken()}`,
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...init.headers,
    },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    const text = await response.text();
    let detail = text;
    try {
      const parsed = JSON.parse(text);
      detail = parsed.message || parsed.error || text;
    } catch { /* plain response */ }
    throw Object.assign(new Error(`Descargador SRI: ${detail || `HTTP ${response.status}`}`), { statusCode: response.status });
  }
  if (response.status === 204) return undefined as T;
  const type = response.headers.get('content-type') || '';
  return (type.includes('json') ? response.json() : response.arrayBuffer()) as Promise<T>;
}

function moneyCents(value: string | number | undefined) {
  const amount = Number(value || 0);
  if (!Number.isFinite(amount)) return 0;
  return Math.round(amount * 100);
}

function reportIssueDate(value: string | undefined) {
  if (!value) return new Date();
  const calendarDay = value.slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(calendarDay)) {
    // SRI dates represent a calendar day, not an instant. Noon UTC keeps the
    // same visible day in Ecuador and avoids the previous-day timezone shift.
    return new Date(`${calendarDay}T12:00:00.000Z`);
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

function companyForDriver(companies: PanelCompany[], driver: { ruc: string; category?: string }) {
  return companies.find((company) => company.ruc === driver.ruc || (driver.category === 'C' && company.ruc === driver.ruc.slice(0, 10)));
}

async function matchedDriver(company: PanelCompany) {
  return db.driver.findUnique({ where: { ruc: company.ruc } });
}

async function matchedCooperative(company: PanelCompany) {
  return db.cooperative.findFirst({ where: { OR: [{ ruc: company.ruc }, ...(company.ruc.length === 10 ? [{ ruc: `${company.ruc}001`, category: 'C' }] : [])] } });
}

function sriIdentifier(entity: { ruc: string; category?: string }) {
  return entity.category === 'C' ? entity.ruc.slice(0, 10) : entity.ruc;
}

async function allPanelReports(companyId: string, direction: 'RECEIVED' | 'ISSUED') {
  const reports: PanelReport[] = [];
  const pageSize = 500;
  for (let offset = 0; ; offset += pageSize) {
    const page = await panelRequest<PanelReport[]>(
      `/api/reports?companyId=${encodeURIComponent(companyId)}&documentDirection=${direction}&limit=${pageSize}&offset=${offset}`,
    );
    reports.push(...page);
    if (page.length < pageSize) return reports;
  }
}

export async function syncSriDocuments() {
  const companies = await panelRequest<PanelCompany[]>('/api/companies');
  const notifySettings = await notificationSettings();
  if (notifySettings.notifyExecutionFailures) {
    try {
      const jobs = await panelRequest<any[]>('/api/sync-jobs');
      for (const job of jobs.filter((row) => /(ERROR|FAILED|EXPIRAD)/i.test(String(row.status || '')))) {
        const company = companies.find((row) => row.id === job.company_id);
        if (!company) continue;
        const driver = await matchedDriver(company);
        const cooperative = driver ? null : await matchedCooperative(company);
        await notifyAlertByEmail({
          cooperativeId: driver?.cooperativeId ?? cooperative?.id,
          driverId: driver?.id,
          environment: 'PRODUCTION',
          deduplicationKey: `sri-download-job:${job.id}`,
          title: 'Falló una descarga automática del SRI',
          message: `${company.name || company.ruc}: ${job.error_detail || job.error || job.status}`,
          kind: 'SRI_FAILURE',
          technicalDetail: { jobId: job.id, status: job.status, periodStart: job.period_start, periodEnd: job.period_end, direction: job.document_direction, error: job.error_detail || job.error },
        });
      }
    } catch { /* La sincronización documental continúa aunque falle el listado de alertas. */ }
  }
  let receivedImported = 0;
  let receivedDuplicates = 0;
  let issuedImported = 0;
  let issuedUpdated = 0;
  let issuedDuplicates = 0;
  let issuedUnsupported = 0;
  let unmatchedCompanies = 0;
  let invalidRecipients = 0;

  for (const company of companies) {
    const adultRefundProfile = company.code.startsWith('AD-') ? await matchedCooperative(company) : null;
    const driver = adultRefundProfile ? null : await matchedDriver(company);
    const cooperative = adultRefundProfile || (driver ? null : await matchedCooperative(company));
    if (!driver && !cooperative) { unmatchedCompanies += 1; continue; }
    const reports = await allPanelReports(company.id, 'RECEIVED');
    for (const report of reports) {
      const existing = driver
        ? await db.expense.findUnique({ where: { accessKey: report.access_key }, select: { id: true } })
        : await db.cooperativeExpense.findUnique({ where: { accessKey: report.access_key }, select: { id: true } });
      if (existing) { receivedDuplicates += 1; continue; }
      const recipient = String(report.buyer_id || '');
      const taxpayerRuc = driver?.ruc ?? cooperative!.ruc;
      if (recipient !== taxpayerRuc && recipient !== taxpayerRuc.slice(0, 10)) {
        invalidRecipients += 1;
        continue;
      }
      const raw = await panelRequest<ArrayBuffer>(`/api/reports/${encodeURIComponent(report.id)}/xml`);
      const xml = Buffer.from(raw);
      if (cooperative) {
        try {
          await db.cooperativeExpense.create({ data: {
            cooperativeId: cooperative.id, accessKey: report.access_key,
            issuerRuc: report.supplier_ruc || 'SIN_RUC', issuerName: report.supplier_name || 'Emisor SRI',
            documentNumber: report.document_number || report.access_key, issuedAt: reportIssueDate(report.issue_date),
            subtotalCents: moneyCents(report.subtotal), vatCents: moneyCents(report.tax), totalCents: moneyCents(report.total),
            description: report.document_type || 'Factura recibida SRI', xml: new Uint8Array(xml),
            sha256: crypto.createHash('sha256').update(xml).digest('hex'),
          } });
          receivedImported += 1;
        } catch (error) {
          if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') receivedDuplicates += 1;
          else throw error;
        }
        continue;
      }
      try {
        await db.expense.create({
          data: {
            driverId: driver!.id,
            accessKey: report.access_key,
            issuerRuc: report.supplier_ruc || 'SIN_RUC',
            issuerName: report.supplier_name || 'Emisor sin razón social',
            documentNumber: report.document_number || report.access_key,
            issuedAt: reportIssueDate(report.issue_date),
            subtotalCents: moneyCents(report.subtotal),
            vatCents: moneyCents(report.tax),
            totalCents: moneyCents(report.total),
            description: report.document_type || 'Factura recibida SRI',
            xml,
            sha256: crypto.createHash('sha256').update(xml).digest('hex'),
          },
        });
        receivedImported += 1;
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') { receivedDuplicates += 1; continue; }
        throw error;
      }
    }

    if (cooperative?.category === 'C') continue;
    const issued = await allPanelReports(company.id, 'ISSUED');
    for (const report of issued) {
      if (!/factura/i.test(report.document_type || '')) { issuedUnsupported += 1; continue; }
      // Los comprobantes anteriores a la ventana de consulta del SRI se registran
      // desde su reporte y no tienen XML. La venta se importa igual: el portal ya
      // los listó como autorizados y sus totales son los que declara el reporte.
      const xml = report.has_xml === false
        ? null
        : Buffer.from(await panelRequest<ArrayBuffer>(`/api/reports/${encodeURIComponent(report.id)}/xml`));
      const ridePdf = report.has_ride
        ? Buffer.from(await panelRequest<ArrayBuffer>(`/api/reports/${encodeURIComponent(report.id)}/pdf`))
        : null;
      const ride = report.invoice_data?.ride;
      const importedFrom = xml ? 'SRI_ISSUED_XML' : 'SRI_ISSUED_REPORT';
      const customerRuc = report.buyer_id || ride?.buyerId || null;
      const customerName = report.buyer_name || ride?.buyerName || null;
      const rideDetail = ride?.detailText || null;
      const taxpayer = driver ?? cooperative!;
      const [establishment = taxpayer.establishment, emissionPoint = taxpayer.emissionPoint, sequenceText = '0'] = String(report.document_number || '').split('-');
      const sequence = Number(sequenceText);
      if (cooperative) {
        const existingCompanyInvoice = await db.cooperativeMemberInvoice.findFirst({ where: { OR: [
          { accessKey: report.access_key },
          ...(Number.isInteger(sequence) && sequence >= 0 ? [{ cooperativeId: cooperative.id, establishment, emissionPoint, sequence }] : []),
        ] } });
        if (existingCompanyInvoice) {
          await db.cooperativeMemberInvoice.update({ where: { id: existingCompanyInvoice.id }, data: {
            accessKey: existingCompanyInvoice.accessKey || report.access_key, status: 'AUTHORIZED',
            authorizedAt: report.authorization_date ? new Date(report.authorization_date) : existingCompanyInvoice.authorizedAt || reportIssueDate(report.issue_date),
            authorizedXml: xml ? new Uint8Array(xml) : existingCompanyInvoice.authorizedXml,
            ridePdf: ridePdf ? new Uint8Array(ridePdf) : existingCompanyInvoice.ridePdf,
            buyerRuc: existingCompanyInvoice.buyerRuc || report.buyer_id || ride?.buyerId || null,
            buyerName: existingCompanyInvoice.buyerName || report.buyer_name || ride?.buyerName || null,
            description: ride?.detailText || existingCompanyInvoice.description,
            sriResponse: { importedFrom, synchronizedAt: new Date().toISOString(), panelDocumentId: report.id, rideDetail: ride?.detailText || null },
          } });
          issuedUpdated += 1;
          continue;
        }
        try {
          await db.cooperativeMemberInvoice.create({ data: {
            cooperativeId: cooperative.id, idempotencyKey: `sri-company-issued:${report.access_key}`, environment: 'PRODUCTION',
            establishment, emissionPoint, sequence: Number.isInteger(sequence) ? sequence : 0, accessKey: report.access_key,
            description: ride?.detailText || report.document_type || 'Factura emitida sincronizada del SRI',
            subtotalCents: moneyCents(report.subtotal), vatCents: moneyCents(report.tax), totalCents: moneyCents(report.total),
            status: 'AUTHORIZED', authorizedAt: report.authorization_date ? new Date(report.authorization_date) : reportIssueDate(report.issue_date),
            authorizedXml: xml ? new Uint8Array(xml) : null, ridePdf: ridePdf ? new Uint8Array(ridePdf) : null,
            buyerRuc: report.buyer_id || ride?.buyerId || null, buyerName: report.buyer_name || ride?.buyerName || null,
            sriResponse: { importedFrom, synchronizedAt: new Date().toISOString(), panelDocumentId: report.id, rideDetail: ride?.detailText || null },
          } });
          issuedImported += 1;
        } catch (error) {
          if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') issuedDuplicates += 1;
          else throw error;
        }
        continue;
      }
      const existing = await db.invoice.findFirst({
        where: {
          OR: [
            { accessKey: report.access_key },
            ...(Number.isInteger(sequence) && sequence >= 0 ? [{ driverId: driver!.id, establishment, emissionPoint, sequence }] : []),
          ],
        },
      });
      if (existing) {
        const previousResponse = existing.sriResponse && typeof existing.sriResponse === 'object' && !Array.isArray(existing.sriResponse)
          ? existing.sriResponse as Prisma.JsonObject
          : {};
        await db.invoice.update({
          where: { id: existing.id },
          data: {
            accessKey: existing.accessKey || report.access_key,
            status: 'AUTHORIZED',
            authorizedAt: report.authorization_date ? new Date(report.authorization_date) : existing.authorizedAt || reportIssueDate(report.issue_date),
            sriResponse: {
              ...previousResponse,
              importedFrom,
              synchronizedAt: new Date().toISOString(),
              panelDocumentId: report.id,
              customerRuc: customerRuc || previousResponse.customerRuc || null,
              customerName: customerName || previousResponse.customerName || null,
              rideDetail: rideDetail || previousResponse.rideDetail || null,
            },
          },
        });
        if (xml) await storeArtifact(existing.id, 'AUTHORIZED_XML', xml);
        if (ridePdf) await storeArtifact(existing.id, 'RIDE_PDF', ridePdf);
        issuedUpdated += 1;
        continue;
      }
      try {
        const invoice = await db.invoice.create({
          data: {
            cooperativeId: driver!.cooperativeId,
            driverId: driver!.id,
            idempotencyKey: `sri-issued:${report.access_key}`,
            environment: 'PRODUCTION',
            establishment,
            emissionPoint,
            sequence: Number.isInteger(sequence) ? sequence : 0,
            accessKey: report.access_key,
            description: report.document_type || 'Factura emitida sincronizada del SRI',
            subtotalCents: moneyCents(report.subtotal),
            vatCents: moneyCents(report.tax),
            totalCents: moneyCents(report.total),
            status: 'AUTHORIZED',
            authorizedAt: report.authorization_date ? new Date(report.authorization_date) : reportIssueDate(report.issue_date),
            sriResponse: { importedFrom, synchronizedAt: new Date().toISOString(), panelDocumentId: report.id, customerRuc, customerName, rideDetail },
          },
        });
        if (xml) await storeArtifact(invoice.id, 'AUTHORIZED_XML', xml);
        if (ridePdf) await storeArtifact(invoice.id, 'RIDE_PDF', ridePdf);
        issuedImported += 1;
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') { issuedDuplicates += 1; continue; }
        throw error;
      }
    }
  }
  return {
    received: { imported: receivedImported, duplicates: receivedDuplicates },
    issued: { imported: issuedImported, updated: issuedUpdated, duplicates: issuedDuplicates, unsupported: issuedUnsupported },
    imported: receivedImported + issuedImported,
    duplicates: receivedDuplicates + issuedDuplicates,
    unmatchedCompanies,
    invalidRecipients,
    companies: companies.length,
  };
}

export const syncSriReceivedDocuments = syncSriDocuments;

const credentialInput = z.object({ username: z.string().trim().min(1), password: z.string().min(8) });
const jobInput = z.object({ documentDirection: z.enum(['RECEIVED', 'ISSUED']).default('RECEIVED'), periodMode: z.enum(['DAY', 'WEEK', 'MONTH', 'YEAR']), referenceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).superRefine((value, ctx) => { if (value.documentDirection === 'ISSUED' && value.periodMode === 'YEAR') ctx.addIssue({ code: 'custom', message: 'Emitidos permite como máximo un mes', path: ['periodMode'] }); });
const scheduleInput = z.object({ documentDirection: z.enum(['RECEIVED', 'ISSUED']).default('RECEIVED'), cadence: z.enum(['DAILY', 'WEEKLY', 'MONTHLY']), periodMode: z.enum(['DAY', 'WEEK', 'MONTH', 'YEAR']), localTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), timezone: z.string().default('America/Guayaquil'), weekday: z.number().int().min(1).max(7).nullable().optional(), monthDay: z.number().int().min(1).max(28).nullable().optional() }).superRefine((value, ctx) => { if (value.documentDirection === 'ISSUED' && value.periodMode === 'YEAR') ctx.addIssue({ code: 'custom', message: 'Emitidos permite como máximo un mes', path: ['periodMode'] }); });
const dailySchedulesInput = z.object({
  receivedTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).default('02:00'),
  issuedTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).default('03:00'),
  timezone: z.string().default('America/Guayaquil'),
}).strict();

async function startCredentialCheck(ruc: string, body: z.infer<typeof credentialInput>) {
  return panelRequest<PanelCredentialCheck>('/api/credential-checks', {
    method: 'POST',
    body: JSON.stringify({ ruc, ...body }),
  });
}

async function credentialCheckForRuc(checkId: string, ruc: string) {
  const check = await panelRequest<PanelCredentialCheck>(`/api/credential-checks/${encodeURIComponent(checkId)}`);
  if (check.ruc !== ruc) {
    throw Object.assign(new Error('La verificación de credenciales no pertenece a este contribuyente.'), { statusCode: 404 });
  }
  return check;
}

async function commitCredentialCheck(checkId: string, ruc: string, code: string, name: string) {
  await credentialCheckForRuc(checkId, ruc);
  return panelRequest<{ ok: true; company: PanelCompany }>(
    `/api/credential-checks/${encodeURIComponent(checkId)}/commit`,
    { method: 'POST', body: JSON.stringify({ code, name }) },
  );
}

export async function registerSriDownloaderRoutes(app: FastifyInstance) {
  app.get('/drivers/:id/sri-downloads', async (req) => {
    const { id } = req.params as { id: string };
    const driver = await db.driver.findUniqueOrThrow({
      where: { id },
      include: { cooperative: { select: { legalName: true } }, _count: { select: { expenses: true } } },
    });
    await assertCooperativeAccess(userOf(req), driver.cooperativeId);
    const [companies, schedules, jobs, dashboard] = await Promise.all([
      panelRequest<PanelCompany[]>('/api/companies'),
      panelRequest<any[]>('/api/schedules'),
      panelRequest<any[]>('/api/sync-jobs'),
      panelRequest<any>('/api/dashboard'),
    ]);
    const company = companyForDriver(companies, driver);
    const [receivedStats, issuedStats] = company
      ? await Promise.all([
        panelRequest<any>(`/api/reports/stats?companyId=${encodeURIComponent(company.id)}&documentDirection=RECEIVED`),
        panelRequest<any>(`/api/reports/stats?companyId=${encodeURIComponent(company.id)}&documentDirection=ISSUED`),
      ])
      : [null, null];
    const receivedReports = Number(receivedStats?.summary?.document_count || 0);
    const issuedReports = Number(issuedStats?.summary?.document_count || 0);
    const companyJobs = company ? jobs.filter((row) => row.company_id === company.id) : [];
    const lastSynchronizedAt = companyJobs
      .map((row) => row.finished_at)
      .filter(Boolean)
      .sort()
      .at(-1) || null;
    return {
      driver,
      automationOnline: Boolean(dashboard.automation?.online),
      automationLastSeenAt: dashboard.automation?.last_seen_at || null,
      sriCompany: company || null,
      schedules: company ? schedules.filter((row) => row.company_id === company.id) : [],
      jobs: companyJobs,
      reports: receivedReports + issuedReports,
      receivedReports,
      issuedReports,
      lastSynchronizedAt,
    };
  });

  app.get('/cooperatives/:id/sri-downloads', async (req) => {
    const { id } = req.params as { id: string };
    const cooperative = await db.cooperative.findUniqueOrThrow({ where: { id }, include: { _count: { select: { expenses: true, memberInvoices: true } } } });
    await assertCooperativeAccess(userOf(req), id);
    const [companies, schedules, jobs, dashboard] = await Promise.all([
      panelRequest<PanelCompany[]>('/api/companies'), panelRequest<any[]>('/api/schedules'),
      panelRequest<any[]>('/api/sync-jobs'), panelRequest<any>('/api/dashboard'),
    ]);
    const company = companyForDriver(companies, cooperative);
    const [receivedStats, issuedStats] = company ? await Promise.all([
      panelRequest<any>(`/api/reports/stats?companyId=${encodeURIComponent(company.id)}&documentDirection=RECEIVED`),
      panelRequest<any>(`/api/reports/stats?companyId=${encodeURIComponent(company.id)}&documentDirection=ISSUED`),
    ]) : [null, null];
    const companyJobs = company ? jobs.filter((row) => row.company_id === company.id) : [];
    return {
      cooperative, automationOnline: Boolean(dashboard.automation?.online),
      automationLastSeenAt: dashboard.automation?.last_seen_at || null, sriCompany: company || null,
      schedules: company ? schedules.filter((row) => row.company_id === company.id) : [], jobs: companyJobs,
      receivedReports: Number(receivedStats?.summary?.document_count || 0),
      issuedReports: Number(issuedStats?.summary?.document_count || 0),
      reports: Number(receivedStats?.summary?.document_count || 0) + Number(issuedStats?.summary?.document_count || 0),
      lastSynchronizedAt: companyJobs.map((row) => row.finished_at).filter(Boolean).sort().at(-1) || null,
    };
  });

  app.get('/sri-downloads', async (req) => {
    const ids = await allowedCooperatives(userOf(req));
    const [companies, schedules, jobs, dashboard, drivers] = await Promise.all([
      panelRequest<PanelCompany[]>('/api/companies'),
      panelRequest<any[]>('/api/schedules'),
      panelRequest<any[]>('/api/sync-jobs'),
      panelRequest<any>('/api/dashboard'),
      db.driver.findMany({
        where: { deletedAt: null, ...(ids ? { cooperativeId: { in: ids } } : {}) },
        include: { cooperative: { select: { legalName: true } }, _count: { select: { expenses: true } } },
        orderBy: { legalName: 'asc' },
      }),
    ]);
    const totals = await db.expense.groupBy({
      by: ['driverId'],
      where: { driverId: { in: drivers.map((driver) => driver.id) } },
      _sum: { subtotalCents: true, vatCents: true, totalCents: true },
    });
    const sums = new Map(totals.map((row) => [row.driverId, row._sum]));
    const jobCounts = Object.fromEntries((dashboard.jobs || []).map((row: any) => [row.status, Number(row.count || 0)]));
    return {
      dashboard: {
        ...dashboard,
        automationOnline: Boolean(dashboard.automation?.online),
        pendingJobs: Number(jobCounts.PENDIENTE || 0),
        interventionJobs: Object.entries(jobCounts).filter(([status]) => /ERROR|EXPIRADA|INTERVENCION/.test(status)).reduce((sum, [, count]) => sum + Number(count || 0), 0),
      },
      drivers: drivers.map((driver) => {
        const company = companyForDriver(companies, driver);
        return {
          ...driver,
          sriCompany: company || null,
          sriSchedules: company ? schedules.filter((row) => row.company_id === company.id) : [],
          sriJobs: company ? jobs.filter((row) => row.company_id === company.id) : [],
          expenseTotals: sums.get(driver.id) || { subtotalCents: 0, vatCents: 0, totalCents: 0 },
        };
      }),
    };
  });

  app.post('/drivers/:id/sri-downloads/credentials/check', async (req, reply) => {
    const { id } = req.params as { id: string };
    const driver = await db.driver.findUniqueOrThrow({ where: { id } });
    await assertCooperativeAccess(userOf(req), driver.cooperativeId);
    const body = credentialInput.parse(req.body);
    const check = await startCredentialCheck(driver.ruc, body);
    await audit(userOf(req).id, 'VERIFY_SRI_DOWNLOAD_CREDENTIAL', 'Driver', id, { username: body.username, checkId: check.id });
    return reply.code(202).send(check);
  });

  app.get('/drivers/:id/sri-downloads/credentials/check/:checkId', async (req) => {
    const { id, checkId } = req.params as { id: string; checkId: string };
    const driver = await db.driver.findUniqueOrThrow({ where: { id } });
    await assertCooperativeAccess(userOf(req), driver.cooperativeId);
    return credentialCheckForRuc(checkId, driver.ruc);
  });

  app.post('/drivers/:id/sri-downloads/credentials/check/:checkId/commit', async (req, reply) => {
    const { id, checkId } = req.params as { id: string; checkId: string };
    const driver = await db.driver.findUniqueOrThrow({ where: { id } });
    await assertCooperativeAccess(userOf(req), driver.cooperativeId);
    const result = await commitCredentialCheck(checkId, driver.ruc, `RUC-${driver.ruc}`, driver.legalName);
    await audit(userOf(req).id, 'SAVE_VERIFIED_SRI_DOWNLOAD_CREDENTIAL', 'Driver', id, { checkId, username: result.company.username });
    return reply.send(result);
  });

  app.put('/drivers/:id/sri-downloads/credentials', async (_req, reply) => {
    return reply.code(409).send({
      message: 'Por seguridad, primero debes verificar el usuario y la clave con el SRI.',
    });
  });

  app.post('/drivers/:id/sri-downloads/jobs', async (req, reply) => {
    const { id } = req.params as { id: string };
    const driver = await db.driver.findUniqueOrThrow({ where: { id } });
    await assertCooperativeAccess(userOf(req), driver.cooperativeId);
    const body = jobInput.parse(req.body);
    const company = companyForDriver(await panelRequest<PanelCompany[]>('/api/companies'), driver);
    if (!company) return reply.code(409).send({ message: 'Primero guarda las credenciales SRI de este contribuyente' });
    const result = await panelRequest('/api/sync-jobs', { method: 'POST', body: JSON.stringify({ companyId: company.id, ...body }) });
    await audit(userOf(req).id, 'QUEUE_SRI_DOWNLOAD', 'Driver', id, body);
    return reply.code(201).send(result);
  });

  app.post('/drivers/:id/sri-downloads/schedules', async (req, reply) => {
    const { id } = req.params as { id: string };
    const driver = await db.driver.findUniqueOrThrow({ where: { id } });
    await assertCooperativeAccess(userOf(req), driver.cooperativeId);
    const body = scheduleInput.parse(req.body);
    const company = companyForDriver(await panelRequest<PanelCompany[]>('/api/companies'), driver);
    if (!company) return reply.code(409).send({ message: 'Primero guarda las credenciales SRI de este contribuyente' });
    const result = await panelRequest(`/api/companies/${encodeURIComponent(company.id)}/schedules`, { method: 'POST', body: JSON.stringify(body) });
    await audit(userOf(req).id, 'CREATE_SRI_DOWNLOAD_SCHEDULE', 'Driver', id, body);
    return reply.code(201).send(result);
  });

  app.post('/drivers/:id/sri-downloads/schedules/daily-defaults', async (req, reply) => {
    const { id } = req.params as { id: string };
    const driver = await db.driver.findUniqueOrThrow({ where: { id } });
    await assertCooperativeAccess(userOf(req), driver.cooperativeId);
    const body = dailySchedulesInput.parse(req.body || {});
    const company = companyForDriver(await panelRequest<PanelCompany[]>('/api/companies'), driver);
    if (!company) return reply.code(409).send({ message: 'Primero guarda las credenciales SRI de este contribuyente' });
    const result = await panelRequest(`/api/companies/${encodeURIComponent(company.id)}/schedules/daily-defaults`, {
      method: 'POST', body: JSON.stringify(body),
    });
    await audit(userOf(req).id, 'ENABLE_DAILY_SRI_DOWNLOADS', 'Driver', id, body);
    return reply.send(result);
  });

  app.post('/cooperatives/:id/sri-downloads/credentials/check', async (req, reply) => {
    const { id } = req.params as { id: string };
    const cooperative = await db.cooperative.findUniqueOrThrow({ where: { id } });
    if (cooperative.category === 'C' && !config.ENABLE_VAT_REFUND_ADULTS) return reply.code(404).send({ message: 'El módulo Devolución de IVA está deshabilitado' });
    await assertCooperativeAccess(userOf(req), id);
    const body = credentialInput.parse(req.body);
    const identifier = sriIdentifier(cooperative);
    const login = cooperative.category === 'C' ? { ...body, username: identifier } : body;
    const check = await startCredentialCheck(identifier, login);
    await audit(userOf(req).id, 'VERIFY_COMPANY_SRI_CREDENTIAL', 'Cooperative', id, { username: login.username, checkId: check.id });
    return reply.code(202).send(check);
  });

  app.get('/cooperatives/:id/sri-downloads/credentials/check/:checkId', async (req) => {
    const { id, checkId } = req.params as { id: string; checkId: string };
    const cooperative = await db.cooperative.findUniqueOrThrow({ where: { id } });
    await assertCooperativeAccess(userOf(req), id);
    return credentialCheckForRuc(checkId, sriIdentifier(cooperative));
  });

  app.post('/cooperatives/:id/sri-downloads/credentials/check/:checkId/commit', async (req, reply) => {
    const { id, checkId } = req.params as { id: string; checkId: string };
    const cooperative = await db.cooperative.findUniqueOrThrow({ where: { id } });
    await assertCooperativeAccess(userOf(req), id);
    if (cooperative.category === 'C' && !config.ENABLE_VAT_REFUND_ADULTS) return reply.code(404).send({ message: 'El módulo Devolución de IVA está deshabilitado' });
    const identifier = sriIdentifier(cooperative);
    const result = await commitCredentialCheck(checkId, identifier, `${cooperative.category === 'C' ? 'AD' : 'EMPRESA'}-${identifier}`, cooperative.legalName);
    if (cooperative.category === 'C') await db.cooperative.update({ where: { id }, data: { status: 'ACTIVE', validationData: { source: 'SRI_LOGIN', identification: identifier, validatedAt: new Date().toISOString() } } });
    await audit(userOf(req).id, 'SAVE_VERIFIED_COMPANY_SRI_CREDENTIAL', 'Cooperative', id, { checkId, username: result.company.username });
    return reply.send(result);
  });

  app.put('/cooperatives/:id/sri-downloads/credentials', async (_req, reply) => {
    return reply.code(409).send({
      message: 'Por seguridad, primero debes verificar el usuario y la clave con el SRI.',
    });
  });

  app.post('/cooperatives/:id/sri-downloads/jobs', async (req, reply) => {
    const { id } = req.params as { id: string };
    const cooperative = await db.cooperative.findUniqueOrThrow({ where: { id } });
    await assertCooperativeAccess(userOf(req), id);
    const body = jobInput.parse(req.body);
    if (cooperative.category === 'C') {
      if (!config.ENABLE_VAT_REFUND_ADULTS) return reply.code(404).send({ message: 'El módulo Devolución de IVA está deshabilitado' });
      if (body.documentDirection !== 'RECEIVED') return reply.code(409).send({ message: 'Adulto mayor permite únicamente descargar comprobantes recibidos' });
    }
    const company = companyForDriver(await panelRequest<PanelCompany[]>('/api/companies'), cooperative);
    if (!company) return reply.code(409).send({ message: 'Primero guarda las credenciales SRI de la empresa' });
    const result = await panelRequest('/api/sync-jobs', { method: 'POST', body: JSON.stringify({ companyId: company.id, ...body }) });
    await audit(userOf(req).id, 'QUEUE_COMPANY_SRI_DOWNLOAD', 'Cooperative', id, body);
    return reply.code(201).send(result);
  });

  app.post('/cooperatives/:id/sri-downloads/schedules', async (req, reply) => {
    const { id } = req.params as { id: string };
    const cooperative = await db.cooperative.findUniqueOrThrow({ where: { id } });
    await assertCooperativeAccess(userOf(req), id);
    const body = scheduleInput.parse(req.body);
    if (cooperative.category === 'C') {
      if (!config.ENABLE_VAT_REFUND_ADULTS) return reply.code(404).send({ message: 'El módulo Devolución de IVA está deshabilitado' });
      if (body.documentDirection !== 'RECEIVED') return reply.code(409).send({ message: 'Adulto mayor permite únicamente programar comprobantes recibidos' });
    }
    const company = companyForDriver(await panelRequest<PanelCompany[]>('/api/companies'), cooperative);
    if (!company) return reply.code(409).send({ message: 'Primero guarda las credenciales SRI de la empresa' });
    const result = await panelRequest(`/api/companies/${encodeURIComponent(company.id)}/schedules`, { method: 'POST', body: JSON.stringify(body) });
    await audit(userOf(req).id, 'CREATE_COMPANY_SRI_SCHEDULE', 'Cooperative', id, body);
    return reply.code(201).send(result);
  });

  app.post('/cooperatives/:id/sri-downloads/schedules/daily-defaults', async (req, reply) => {
    const { id } = req.params as { id: string };
    const cooperative = await db.cooperative.findUniqueOrThrow({ where: { id } });
    if (cooperative.category === 'C') return reply.code(409).send({ message: 'Para adulto mayor configura únicamente la programación de comprobantes recibidos' });
    await assertCooperativeAccess(userOf(req), id);
    const body = dailySchedulesInput.parse(req.body || {});
    const company = companyForDriver(await panelRequest<PanelCompany[]>('/api/companies'), cooperative);
    if (!company) return reply.code(409).send({ message: 'Primero guarda las credenciales SRI de la empresa' });
    const result = await panelRequest(`/api/companies/${encodeURIComponent(company.id)}/schedules/daily-defaults`, { method: 'POST', body: JSON.stringify(body) });
    await audit(userOf(req).id, 'ENABLE_COMPANY_DAILY_SRI_DOWNLOADS', 'Cooperative', id, body);
    return reply.send(result);
  });

  app.post('/sri-downloads/jobs/:jobId/retry', async (req) => {
    const { jobId } = req.params as { jobId: string };
    const result = await panelRequest(`/api/sync-jobs/${encodeURIComponent(jobId)}/retry`, { method: 'POST', body: '{}' });
    await audit(userOf(req).id, 'RETRY_SRI_DOWNLOAD', 'SriDownloadJob', jobId);
    return result;
  });

  app.delete('/sri-downloads/jobs/:jobId', async (req, reply) => {
    const { jobId } = req.params as { jobId: string };
    await panelRequest(`/api/sync-jobs/${encodeURIComponent(jobId)}`, { method: 'DELETE' });
    await audit(userOf(req).id, 'DELETE_SRI_DOWNLOAD', 'SriDownloadJob', jobId);
    return reply.code(204).send();
  });

  app.post('/sri-downloads/sync', async (req) => {
    const result = await syncSriDocuments();
    await audit(userOf(req).id, 'SYNC_SRI_RECEIVED_DOCUMENTS', 'Expense', undefined, result);
    return result;
  });

  app.get('/drivers/:id/expenses/:expenseId/xml', async (req, reply) => {
    const { id, expenseId } = req.params as { id: string; expenseId: string };
    const driver = await db.driver.findUniqueOrThrow({ where: { id } });
    await assertCooperativeAccess(userOf(req), driver.cooperativeId);
    const expense = await db.expense.findFirstOrThrow({ where: { id: expenseId, driverId: id } });
    return reply.header('Content-Type', 'application/xml; charset=utf-8').header('Content-Disposition', `attachment; filename="${expense.documentNumber || expense.accessKey}.xml"`).send(Buffer.from(expense.xml));
  });
}
