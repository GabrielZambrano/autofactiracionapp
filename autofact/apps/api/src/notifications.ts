import { readArtifact } from './artifacts.js';
import { db } from './lib.js';
import { notificationSettings, notificationTransport, sender } from './notification-settings.js';
import { config } from './config.js';

type Logger = { error: (data: unknown, message: string) => void };
const uniqueEmails = (...groups: Array<Array<string | null | undefined>>) => [...new Set(groups.flat().filter(Boolean) as string[])];
const environmentName = (environment: string) => environment === 'PRODUCTION' ? 'PRODUCCIÓN' : 'PRUEBAS';
const escapeHtml = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' })[char]!);

function invoiceHtml(input: { environment: string; number: string; accessKey?: string | null; emitter: string; buyer: string; description: string; subtotalCents: number; vatCents: number; totalCents: number }) {
  const mode = environmentName(input.environment);
  return `<div style="font-family:Arial,sans-serif;max-width:680px;color:#172b4d"><div style="padding:18px 24px;background:#102239;color:#fff;border-radius:12px 12px 0 0"><small>COMPROBANTE ELECTRÓNICO · ${mode}</small><h2 style="margin:8px 0 0">Factura ${escapeHtml(input.number)}</h2></div><div style="padding:24px;border:1px solid #dce5ef;border-top:0"><p>El comprobante fue autorizado en ambiente de <b>${mode}</b>.</p><table style="width:100%;border-collapse:collapse"><tr><td style="padding:8px;border-bottom:1px solid #eee">Emisor</td><td style="padding:8px;border-bottom:1px solid #eee"><b>${escapeHtml(input.emitter)}</b></td></tr><tr><td style="padding:8px;border-bottom:1px solid #eee">Receptor</td><td style="padding:8px;border-bottom:1px solid #eee">${escapeHtml(input.buyer)}</td></tr><tr><td style="padding:8px;border-bottom:1px solid #eee">Descripción</td><td style="padding:8px;border-bottom:1px solid #eee">${escapeHtml(input.description)}</td></tr><tr><td style="padding:8px;border-bottom:1px solid #eee">Subtotal</td><td style="padding:8px;border-bottom:1px solid #eee">$${(input.subtotalCents / 100).toFixed(2)}</td></tr><tr><td style="padding:8px;border-bottom:1px solid #eee">IVA</td><td style="padding:8px;border-bottom:1px solid #eee">$${(input.vatCents / 100).toFixed(2)}</td></tr><tr><td style="padding:8px">Total</td><td style="padding:8px"><b>$${(input.totalCents / 100).toFixed(2)}</b></td></tr></table><p style="margin-top:22px"><b>Clave de acceso</b><br><code style="word-break:break-all">${escapeHtml(input.accessKey || 'No disponible')}</code></p><p style="font-size:13px;color:#5c6f82">Se adjuntan el XML y la representación impresa RIDE disponibles. Conserve el XML como documento tributario electrónico.</p></div></div>`;
}

async function mailFailure(input: { cooperativeId?: string; driverId?: string; key: string; title: string; message: string }, error: unknown, log?: Logger) {
  const detail = error instanceof Error ? error.message : 'Error SMTP desconocido';
  await db.alert.upsert({
    where: { deduplicationKey: input.key },
    update: { status: 'OPEN', message: input.message, technicalDetail: { message: detail } },
    create: { cooperativeId: input.cooperativeId, driverId: input.driverId, kind: 'EMAIL_FAILURE', deduplicationKey: input.key, title: input.title, message: input.message, technicalDetail: { message: detail } },
  });
  log?.error({ err: error, key: input.key }, 'email delivery failed');
}

export async function verifyEmailTransport() {
  const { transport } = await notificationTransport();
  if (!transport) return false;
  await transport.verify();
  return true;
}

export async function sendTestNotification(recipient?: string) {
  const { settings, transport } = await notificationTransport();
  if (!transport) throw Object.assign(new Error('Configura el correo Gmail y su clave de aplicación'), { statusCode: 409 });
  const recipients = uniqueEmails([recipient], settings.alertRecipients);
  if (!recipients.length) throw Object.assign(new Error('Configura al menos un destinatario de alertas'), { statusCode: 409 });
  await transport.verify();
  await transport.sendMail({ from: sender(settings), to: recipients, subject: '[Auto Facturación] Prueba de notificaciones', text: 'La configuración SMTP funciona correctamente. Las alertas y comprobantes ya pueden enviarse desde el sistema.', html: '<h2>Configuración correcta</h2><p>Las alertas y los comprobantes electrónicos ya pueden enviarse desde Auto Facturación.</p>' });
  return { deliveredTo: recipients };
}

export async function sendMobileAccessInvitation(input: { recipient: string; legalName: string; identifier: string; temporaryPassword: string; expiresAt: Date; accountType?: 'MEMBER' | 'COMPANY' }) {
  const { settings, transport } = await notificationTransport();
  if (!transport) throw Object.assign(new Error('Configura el correo SMTP antes de enviar accesos'), { statusCode: 409 });
  await transport.verify();
  const expires = input.expiresAt.toLocaleString('es-EC', { timeZone: 'America/Guayaquil' });
  const appUrl = config.MOBILE_APP_DOWNLOAD_URL;
  const company = input.accountType === 'COMPANY';
  const productName = company ? 'AutoFact Empresa' : 'AutoFact Socio';
  await transport.sendMail({
    from: sender(settings), to: input.recipient,
    subject: `[${productName}] Active su acceso`,
    text: `Hola ${input.legalName}.\n\nSu acceso a ${productName} está listo.\nUsuario: ${input.identifier}\nClave temporal: ${input.temporaryPassword}\nAcceso: ${appUrl}\n\nLa clave temporal caduca el ${expires}. Su clave anterior seguirá funcionando hasta que ingrese correctamente con esta nueva clave. Esta no es su clave del SRI.`,
    html: `<div style="font-family:Arial,sans-serif;max-width:640px;color:#172b4d"><div style="background:#102239;color:#fff;padding:22px;border-radius:12px 12px 0 0"><small>ACTIVACIÓN SEGURA</small><h2 style="margin:8px 0 0">${productName}</h2></div><div style="padding:24px;border:1px solid #dce5ef;border-top:0"><p>Hola <b>${escapeHtml(input.legalName)}</b>, su acceso está listo.</p><div style="padding:18px;background:#eef7fa;border-radius:10px"><b>Usuario (RUC o cédula)</b><br><code>${escapeHtml(input.identifier)}</code><br><br><b>Clave temporal</b><br><code style="font-size:20px;letter-spacing:2px">${escapeHtml(input.temporaryPassword)}</code></div><p>Esta clave caduca el <b>${escapeHtml(expires)}</b>. La clave anterior seguirá funcionando hasta que utilice correctamente la nueva.</p><p><a href="${escapeHtml(appUrl)}" style="display:inline-block;padding:12px 18px;background:#22b6d4;color:#071726;text-decoration:none;border-radius:8px;font-weight:bold">Abrir AutoFact</a></p><p style="font-size:13px;color:#5c6f82"><b>Esta no es su clave del SRI.</b> No comparta este correo ni su clave temporal.</p></div></div>`,
  });
  return { deliveredTo: input.recipient, expiresAt: input.expiresAt };
}

export async function notifyAuthorizedInvoice(invoiceId: string, log?: Logger) {
  const invoice = await db.invoice.findUniqueOrThrow({ where: { id: invoiceId }, include: { cooperative: true, driver: true, artifacts: true } });
  if (invoice.emailSentAt) return true;
  const { settings, transport } = await notificationTransport();
  if (!settings.sendInvoiceEmails || !transport) return false;
  const number = `${invoice.establishment}-${invoice.emissionPoint}-${String(invoice.sequence).padStart(9, '0')}`;
  const detail = (invoice.sriResponse ?? {}) as Record<string, any>;
  const buyerIsFinalConsumer = detail.buyerMode === 'FINAL_CONSUMER';
  const target = buyerIsFinalConsumer ? [] : [invoice.cooperative.email];
  const recipients = uniqueEmails(target, settings.invoiceCopyRecipients);
  if (!recipients.length) return false;
  try {
    const attachments = await Promise.all(invoice.artifacts.filter((artifact) => ['AUTHORIZED_XML', 'RIDE_PDF'].includes(artifact.kind)).map(async (artifact) => ({ filename: artifact.kind === 'RIDE_PDF' ? `factura-${number}.pdf` : `factura-${number}.xml`, content: await readArtifact(artifact.storageKey), contentType: artifact.kind === 'RIDE_PDF' ? 'application/pdf' : 'application/xml' })));
    const summary = { environment: invoice.environment, number, accessKey: invoice.accessKey, emitter: invoice.driver.legalName, buyer: buyerIsFinalConsumer ? 'CONSUMIDOR FINAL' : invoice.cooperative.legalName, description: invoice.description, subtotalCents: invoice.subtotalCents, vatCents: invoice.vatCents, totalCents: invoice.totalCents };
    await transport.sendMail({ from: sender(settings), to: target.length ? target : recipients, bcc: target.length ? settings.invoiceCopyRecipients : undefined, subject: `[${environmentName(invoice.environment)}] Factura electrónica autorizada ${number}`, text: `Factura ${number} autorizada en ${environmentName(invoice.environment)}. Clave de acceso: ${invoice.accessKey}. Total: $${(invoice.totalCents / 100).toFixed(2)}.`, html: invoiceHtml(summary), attachments });
    await db.invoice.update({ where: { id: invoice.id }, data: { emailSentAt: new Date() } });
    return true;
  } catch (error) {
    await mailFailure({ cooperativeId: invoice.cooperativeId, driverId: invoice.driverId, key: `email-invoice:${invoice.id}`, title: 'Fallo al enviar factura por correo', message: `No se pudo enviar la factura ${number} por correo` }, error, log);
    return false;
  }
}

export async function notifyAuthorizedCooperativeInvoice(invoiceId: string, log?: Logger) {
  const invoice = await db.cooperativeMemberInvoice.findUniqueOrThrow({ where: { id: invoiceId }, include: { cooperative: true } });
  if (invoice.emailSentAt) return true;
  const { settings, transport } = await notificationTransport();
  if (!settings.sendInvoiceEmails || !transport) return false;
  const target = invoice.buyerEmail && invoice.buyerRuc !== '9999999999999' ? [invoice.buyerEmail] : [];
  const recipients = uniqueEmails(target, settings.invoiceCopyRecipients);
  if (!recipients.length) return false;
  const number = `${invoice.establishment}-${invoice.emissionPoint}-${String(invoice.sequence).padStart(9, '0')}`;
  try {
    const attachments = [invoice.authorizedXml ? { filename: `factura-${number}.xml`, content: Buffer.from(invoice.authorizedXml), contentType: 'application/xml' } : null, invoice.ridePdf ? { filename: `factura-${number}.pdf`, content: Buffer.from(invoice.ridePdf), contentType: 'application/pdf' } : null].filter(Boolean) as Array<{ filename: string; content: Buffer; contentType: string }>;
    const summary = { environment: invoice.environment, number, accessKey: invoice.accessKey, emitter: invoice.cooperative.legalName, buyer: invoice.buyerName || 'Receptor', description: invoice.description, subtotalCents: invoice.subtotalCents, vatCents: invoice.vatCents, totalCents: invoice.totalCents };
    await transport.sendMail({ from: sender(settings), to: target.length ? target : recipients, bcc: target.length ? settings.invoiceCopyRecipients : undefined, subject: `[${environmentName(invoice.environment)}] Factura electrónica autorizada ${number}`, text: `Factura ${number} autorizada en ${environmentName(invoice.environment)}. Clave de acceso: ${invoice.accessKey}. Total: $${(invoice.totalCents / 100).toFixed(2)}.`, html: invoiceHtml(summary), attachments });
    await db.cooperativeMemberInvoice.update({ where: { id: invoice.id }, data: { emailSentAt: new Date() } });
    return true;
  } catch (error) {
    await mailFailure({ cooperativeId: invoice.cooperativeId, key: `email-company-invoice:${invoice.id}`, title: 'Fallo al enviar factura de empresa', message: `No se pudo enviar la factura ${number} por correo` }, error, log);
    return false;
  }
}

export async function notifyAlertByEmail(input: { deduplicationKey: string; title: string; message: string; cooperativeId?: string; driverId?: string; environment?: string; kind?: 'SRI_FAILURE' | 'SIGNATURE_EXPIRING' | 'SIGNATURE_EXPIRED' | 'INVOICE_NOT_PROCESSED' | 'TAX_VALIDATION'; technicalDetail?: Record<string, unknown> }, log?: Logger) {
  const settings = await notificationSettings();
  const cooperative = input.cooperativeId ? await db.cooperative.findUnique({ where: { id: input.cooperativeId }, select: { email: true, legalName: true } }) : null;
  const driver = input.driverId ? await db.driver.findUnique({ where: { id: input.driverId }, select: { email: true, legalName: true } }) : null;
  const alert = await db.alert.upsert({
    where: { deduplicationKey: input.deduplicationKey },
    update: { status: 'OPEN', title: input.title, message: input.message, technicalDetail: input.technicalDetail as never },
    create: { cooperativeId: input.cooperativeId, driverId: input.driverId, kind: input.kind ?? 'SRI_FAILURE', deduplicationKey: input.deduplicationKey, title: input.title, message: input.message, technicalDetail: input.technicalDetail as never },
  });
  if (!settings.sendAlertEmails || alert.emailSentAt) return alert;
  const { transport } = await notificationTransport();
  if (!transport) return alert;
  const recipients = uniqueEmails(settings.alertRecipients, [cooperative?.email], [driver?.email]);
  if (!recipients.length) return alert;
  try {
    const technical = settings.includeTechnicalDetails && input.technicalDetail ? `\n\nDetalle técnico:\n${JSON.stringify(input.technicalDetail, null, 2)}` : '';
    const environmentLabel = input.environment ? environmentName(input.environment) : 'SISTEMA';
    await transport.sendMail({ from: sender(settings), to: recipients, subject: `[ALERTA][${environmentLabel}] ${input.title}`, text: `Ambiente: ${environmentLabel}\n${input.message}${technical}`, html: `<div style="font-family:Arial,sans-serif;max-width:680px"><small style="font-weight:bold;color:#b42318">${environmentLabel}</small><h2 style="color:#b42318">${escapeHtml(input.title)}</h2><p>${escapeHtml(input.message)}</p>${cooperative ? `<p><b>Empresa:</b> ${escapeHtml(cooperative.legalName)}</p>` : ''}${driver ? `<p><b>Socio:</b> ${escapeHtml(driver.legalName)}</p>` : ''}${settings.includeTechnicalDetails && input.technicalDetail ? `<pre style="white-space:pre-wrap;background:#f5f5f5;padding:12px">${escapeHtml(JSON.stringify(input.technicalDetail, null, 2))}</pre>` : ''}</div>` });
    return db.alert.update({ where: { id: alert.id }, data: { emailSentAt: new Date() } });
  } catch (error) {
    log?.error({ err: error, alertId: alert.id }, 'alert email delivery failed');
    return alert;
  }
}

export async function deliverPendingAlerts(log?: Logger) {
  const pending = await db.alert.findMany({ where: { status: { not: 'CLOSED' }, emailSentAt: null }, orderBy: { createdAt: 'asc' }, take: 100 });
  for (const alert of pending) {
    await notifyAlertByEmail({ cooperativeId: alert.cooperativeId ?? undefined, driverId: alert.driverId ?? undefined, deduplicationKey: alert.deduplicationKey, title: alert.title, message: alert.message, kind: alert.kind === 'EMAIL_FAILURE' ? 'SRI_FAILURE' : alert.kind, technicalDetail: (alert.technicalDetail ?? undefined) as Record<string, unknown> | undefined }, log);
  }
  return pending.length;
}

export async function retryRecentInvoiceEmails(log?: Logger) {
  const since = new Date(Date.now() - 48 * 60 * 60_000);
  const [memberInvoices, companyInvoices] = await Promise.all([
    db.invoice.findMany({ where: { status: 'AUTHORIZED', emailSentAt: null, authorizedAt: { gte: since } }, select: { id: true, sriResponse: true }, take: 100 }),
    db.cooperativeMemberInvoice.findMany({ where: { status: 'AUTHORIZED', emailSentAt: null, authorizedAt: { gte: since } }, select: { id: true, sriResponse: true }, take: 100 }),
  ]);
  for (const invoice of memberInvoices) if (!(invoice.sriResponse as Record<string, unknown> | null)?.importedFrom) await notifyAuthorizedInvoice(invoice.id, log);
  for (const invoice of companyInvoices) if (!(invoice.sriResponse as Record<string, unknown> | null)?.importedFrom) await notifyAuthorizedCooperativeInvoice(invoice.id, log);
  return memberInvoices.length + companyInvoices.length;
}
