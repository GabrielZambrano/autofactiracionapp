import { db } from './lib.js';
import { notificationSettings } from './notification-settings.js';
import { deliverPendingAlerts, notifyAlertByEmail, retryRecentInvoiceEmails } from './notifications.js';

let running = false;

export async function runNotificationMonitor(log?: { error: (data: unknown, message: string) => void }) {
  if (running) return;
  running = true;
  try {
    const settings = await notificationSettings();
    if (settings.sendAlertEmails) await deliverPendingAlerts(log);
    if (settings.sendInvoiceEmails) await retryRecentInvoiceEmails(log);
    if (!settings.notifySignatureExpiry) return;
    const now = new Date();
    const limit = new Date(now.getTime() + settings.signatureExpiryDays * 86_400_000);
    const [memberSignatures, companySignatures] = await Promise.all([
      db.electronicSignature.findMany({ where: { status: 'VALID', expiresAt: { lte: limit } }, include: { driver: { select: { id: true, cooperativeId: true, legalName: true, ruc: true } } } }),
      db.cooperativeSignature.findMany({ where: { status: 'VALID', expiresAt: { lte: limit } }, include: { cooperative: { select: { id: true, legalName: true, ruc: true } } } }),
    ]);
    for (const signature of memberSignatures) {
      const expired = signature.expiresAt <= now;
      if (expired) await db.electronicSignature.update({ where: { id: signature.id }, data: { status: 'EXPIRED' } });
      const days = Math.max(0, Math.ceil((signature.expiresAt.getTime() - now.getTime()) / 86_400_000));
      await notifyAlertByEmail({
        cooperativeId: signature.driver.cooperativeId, driverId: signature.driver.id,
        deduplicationKey: `signature:${signature.id}:${expired ? 'expired' : signature.expiresAt.toISOString()}`,
        title: expired ? 'Firma electrónica caducada' : 'Firma electrónica próxima a caducar',
        message: expired ? `La firma de ${signature.driver.legalName} (${signature.driver.ruc}) está caducada.` : `La firma de ${signature.driver.legalName} (${signature.driver.ruc}) caduca en ${days} día(s), el ${signature.expiresAt.toLocaleDateString('es-EC')}.`,
        kind: expired ? 'SIGNATURE_EXPIRED' : 'SIGNATURE_EXPIRING',
        technicalDetail: { signatureId: signature.id, expiresAt: signature.expiresAt.toISOString(), daysRemaining: days },
      }, log);
    }
    for (const signature of companySignatures) {
      const expired = signature.expiresAt <= now;
      if (expired) await db.cooperativeSignature.update({ where: { id: signature.id }, data: { status: 'EXPIRED' } });
      const days = Math.max(0, Math.ceil((signature.expiresAt.getTime() - now.getTime()) / 86_400_000));
      await notifyAlertByEmail({
        cooperativeId: signature.cooperative.id,
        deduplicationKey: `company-signature:${signature.id}:${expired ? 'expired' : signature.expiresAt.toISOString()}`,
        title: expired ? 'Firma de empresa caducada' : 'Firma de empresa próxima a caducar',
        message: expired ? `La firma de ${signature.cooperative.legalName} (${signature.cooperative.ruc}) está caducada.` : `La firma de ${signature.cooperative.legalName} (${signature.cooperative.ruc}) caduca en ${days} día(s), el ${signature.expiresAt.toLocaleDateString('es-EC')}.`,
        kind: expired ? 'SIGNATURE_EXPIRED' : 'SIGNATURE_EXPIRING',
        technicalDetail: { signatureId: signature.id, expiresAt: signature.expiresAt.toISOString(), daysRemaining: days },
      }, log);
    }
  } catch (error) {
    log?.error({ err: error }, 'notification monitor failed');
  } finally {
    running = false;
  }
}
