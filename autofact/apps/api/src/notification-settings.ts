import nodemailer from 'nodemailer';
import { config } from './config.js';
import { db, decrypt, encrypt } from './lib.js';

export type NotificationRuntimeSettings = {
  configured: boolean;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser?: string;
  smtpPassword?: string;
  fromName: string;
  fromEmail: string;
  alertRecipients: string[];
  invoiceCopyRecipients: string[];
  sendInvoiceEmails: boolean;
  sendAlertEmails: boolean;
  notifyExecutionFailures: boolean;
  notifySignatureExpiry: boolean;
  signatureExpiryDays: number;
  includeTechnicalDetails: boolean;
};

const splitEmails = (value: string) => value.split(',').map((email) => email.trim()).filter(Boolean);

export async function notificationSettings(): Promise<NotificationRuntimeSettings> {
  const stored = await db.notificationSetting.findUnique({ where: { id: 'global' } });
  if (stored) {
    const smtpPassword = stored.encryptedPassword && stored.passwordIv
      ? decrypt(stored.encryptedPassword, stored.passwordIv).toString('utf8')
      : undefined;
    return {
      configured: Boolean(stored.smtpUser && smtpPassword),
      smtpHost: stored.smtpHost,
      smtpPort: stored.smtpPort,
      smtpSecure: stored.smtpSecure,
      smtpUser: stored.smtpUser ?? undefined,
      smtpPassword,
      fromName: stored.fromName,
      fromEmail: stored.fromEmail || stored.smtpUser || config.SMTP_FROM,
      alertRecipients: stored.alertRecipients,
      invoiceCopyRecipients: stored.invoiceCopyRecipients,
      sendInvoiceEmails: stored.sendInvoiceEmails,
      sendAlertEmails: stored.sendAlertEmails,
      notifyExecutionFailures: stored.notifyExecutionFailures,
      notifySignatureExpiry: stored.notifySignatureExpiry,
      signatureExpiryDays: stored.signatureExpiryDays,
      includeTechnicalDetails: stored.includeTechnicalDetails,
    };
  }
  return {
    configured: Boolean(config.SMTP_USER && config.SMTP_PASS),
    smtpHost: config.SMTP_HOST,
    smtpPort: config.SMTP_PORT,
    smtpSecure: config.SMTP_SECURE,
    smtpUser: config.SMTP_USER,
    smtpPassword: config.SMTP_PASS,
    fromName: 'Auto Facturación',
    fromEmail: config.SMTP_FROM,
    alertRecipients: splitEmails(config.NOTIFICATION_EMAILS),
    invoiceCopyRecipients: [],
    sendInvoiceEmails: true,
    sendAlertEmails: true,
    notifyExecutionFailures: true,
    notifySignatureExpiry: true,
    signatureExpiryDays: 30,
    includeTechnicalDetails: false,
  };
}

export async function publicNotificationSettings() {
  const settings = await notificationSettings();
  const { smtpPassword: _password, ...safe } = settings;
  return { ...safe, hasPassword: Boolean(settings.smtpPassword) };
}

export async function saveNotificationSettings(input: {
  smtpHost: string; smtpPort: number; smtpSecure: boolean; smtpUser?: string; smtpPassword?: string;
  fromName: string; fromEmail?: string; alertRecipients: string[]; invoiceCopyRecipients: string[];
  sendInvoiceEmails: boolean; sendAlertEmails: boolean; notifyExecutionFailures: boolean;
  notifySignatureExpiry: boolean; signatureExpiryDays: number; includeTechnicalDetails: boolean;
}) {
  const current = await db.notificationSetting.findUnique({ where: { id: 'global' } });
  const { smtpPassword, ...values } = input;
  const passwordToStore = smtpPassword || (!current ? config.SMTP_PASS : undefined);
  const sealed = passwordToStore ? encrypt(Buffer.from(passwordToStore)) : null;
  return db.notificationSetting.upsert({
    where: { id: 'global' },
    create: {
      id: 'global', ...values, smtpUser: values.smtpUser || null, fromEmail: values.fromEmail || null,
      encryptedPassword: sealed ? Uint8Array.from(sealed.encrypted) : null,
      passwordIv: sealed ? Uint8Array.from(sealed.iv) : null,
    },
    update: {
      ...values, smtpUser: values.smtpUser || null, fromEmail: values.fromEmail || null,
      ...(sealed ? { encryptedPassword: Uint8Array.from(sealed.encrypted), passwordIv: Uint8Array.from(sealed.iv) } : {
        encryptedPassword: current?.encryptedPassword,
        passwordIv: current?.passwordIv,
      }),
    },
  });
}

export async function notificationTransport() {
  const settings = await notificationSettings();
  if (!settings.configured || !settings.smtpUser || !settings.smtpPassword) return { settings, transport: null };
  return {
    settings,
    transport: nodemailer.createTransport({
      host: settings.smtpHost,
      port: settings.smtpPort,
      secure: settings.smtpSecure,
      auth: { user: settings.smtpUser, pass: settings.smtpPassword },
      connectionTimeout: 15_000,
      greetingTimeout: 15_000,
      socketTimeout: 30_000,
    }),
  };
}

export function sender(settings: NotificationRuntimeSettings) {
  return `"${settings.fromName.replaceAll('"', '')}" <${settings.fromEmail}>`;
}
