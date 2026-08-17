ALTER TABLE "CooperativeMemberInvoice" ADD COLUMN "emailSentAt" TIMESTAMP(3);
ALTER TABLE "Alert" ADD COLUMN "emailSentAt" TIMESTAMP(3);
ALTER TABLE "Driver" ADD COLUMN "email" TEXT;

CREATE TABLE "NotificationSetting" (
  "id" TEXT NOT NULL DEFAULT 'global',
  "smtpHost" TEXT NOT NULL DEFAULT 'smtp.gmail.com',
  "smtpPort" INTEGER NOT NULL DEFAULT 465,
  "smtpSecure" BOOLEAN NOT NULL DEFAULT true,
  "smtpUser" TEXT,
  "encryptedPassword" BYTEA,
  "passwordIv" BYTEA,
  "fromName" TEXT NOT NULL DEFAULT 'Auto Facturación',
  "fromEmail" TEXT,
  "alertRecipients" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "invoiceCopyRecipients" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "sendInvoiceEmails" BOOLEAN NOT NULL DEFAULT true,
  "sendAlertEmails" BOOLEAN NOT NULL DEFAULT true,
  "notifyExecutionFailures" BOOLEAN NOT NULL DEFAULT true,
  "notifySignatureExpiry" BOOLEAN NOT NULL DEFAULT true,
  "signatureExpiryDays" INTEGER NOT NULL DEFAULT 30,
  "includeTechnicalDetails" BOOLEAN NOT NULL DEFAULT false,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "NotificationSetting_pkey" PRIMARY KEY ("id")
);
