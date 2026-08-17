ALTER TABLE "CooperativeMemberInvoice" ALTER COLUMN "memberId" DROP NOT NULL;
ALTER TABLE "CooperativeMemberInvoice" ADD COLUMN IF NOT EXISTS "customerId" TEXT;
ALTER TABLE "CooperativeMemberInvoice" ADD COLUMN IF NOT EXISTS "buyerRuc" TEXT;
ALTER TABLE "CooperativeMemberInvoice" ADD COLUMN IF NOT EXISTS "buyerName" TEXT;
ALTER TABLE "CooperativeMemberInvoice" ADD COLUMN IF NOT EXISTS "buyerEmail" TEXT;
ALTER TABLE "CooperativeMemberInvoice" ADD COLUMN IF NOT EXISTS "buyerAddress" TEXT;

CREATE TABLE IF NOT EXISTS "CooperativeCustomer" (
  "id" TEXT NOT NULL,
  "cooperativeId" TEXT NOT NULL,
  "identification" TEXT NOT NULL,
  "legalName" TEXT NOT NULL,
  "email" TEXT,
  "address" TEXT,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "CooperativeCustomer_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "CooperativeExpense" (
  "id" TEXT NOT NULL,
  "cooperativeId" TEXT NOT NULL,
  "accessKey" TEXT NOT NULL,
  "issuerRuc" TEXT NOT NULL,
  "issuerName" TEXT NOT NULL,
  "documentNumber" TEXT NOT NULL,
  "issuedAt" TIMESTAMP(3) NOT NULL,
  "subtotalCents" INTEGER NOT NULL,
  "vatCents" INTEGER NOT NULL,
  "totalCents" INTEGER NOT NULL,
  "description" TEXT,
  "xml" BYTEA NOT NULL,
  "sha256" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CooperativeExpense_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "CooperativeInvoiceRule" (
  "id" TEXT NOT NULL,
  "cooperativeId" TEXT NOT NULL,
  "memberId" TEXT,
  "customerId" TEXT,
  "buyerMode" TEXT NOT NULL,
  "weekdays" INTEGER[] NOT NULL,
  "localTime" TEXT NOT NULL,
  "timezone" TEXT NOT NULL DEFAULT 'America/Guayaquil',
  "amountCents" INTEGER NOT NULL,
  "vatBps" INTEGER NOT NULL,
  "description" TEXT NOT NULL,
  "environment" "Environment" NOT NULL DEFAULT 'TESTING',
  "active" BOOLEAN NOT NULL DEFAULT true,
  "pausedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "CooperativeInvoiceRule_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "CooperativeInvoiceExecution" (
  "id" TEXT NOT NULL,
  "ruleId" TEXT NOT NULL,
  "scheduledFor" TIMESTAMP(3) NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "status" "ExecutionStatus" NOT NULL DEFAULT 'SCHEDULED',
  "blockReason" TEXT,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "invoiceId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "CooperativeInvoiceExecution_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "CooperativeCustomer_cooperativeId_identification_key" ON "CooperativeCustomer"("cooperativeId", "identification");
CREATE INDEX IF NOT EXISTS "CooperativeCustomer_cooperativeId_legalName_idx" ON "CooperativeCustomer"("cooperativeId", "legalName");
CREATE UNIQUE INDEX IF NOT EXISTS "CooperativeExpense_accessKey_key" ON "CooperativeExpense"("accessKey");
CREATE UNIQUE INDEX IF NOT EXISTS "CooperativeExpense_sha256_key" ON "CooperativeExpense"("sha256");
CREATE INDEX IF NOT EXISTS "CooperativeExpense_cooperativeId_issuedAt_idx" ON "CooperativeExpense"("cooperativeId", "issuedAt");
CREATE INDEX IF NOT EXISTS "CooperativeMemberInvoice_cooperativeId_authorizedAt_idx" ON "CooperativeMemberInvoice"("cooperativeId", "authorizedAt");
CREATE INDEX IF NOT EXISTS "CooperativeInvoiceRule_cooperativeId_active_idx" ON "CooperativeInvoiceRule"("cooperativeId", "active");
CREATE UNIQUE INDEX IF NOT EXISTS "CooperativeInvoiceExecution_idempotencyKey_key" ON "CooperativeInvoiceExecution"("idempotencyKey");
CREATE UNIQUE INDEX IF NOT EXISTS "CooperativeInvoiceExecution_invoiceId_key" ON "CooperativeInvoiceExecution"("invoiceId");
CREATE INDEX IF NOT EXISTS "CooperativeInvoiceExecution_scheduledFor_status_idx" ON "CooperativeInvoiceExecution"("scheduledFor", "status");

ALTER TABLE "CooperativeCustomer" ADD CONSTRAINT "CooperativeCustomer_cooperativeId_fkey" FOREIGN KEY ("cooperativeId") REFERENCES "Cooperative"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CooperativeExpense" ADD CONSTRAINT "CooperativeExpense_cooperativeId_fkey" FOREIGN KEY ("cooperativeId") REFERENCES "Cooperative"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CooperativeMemberInvoice" ADD CONSTRAINT "CooperativeMemberInvoice_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "CooperativeCustomer"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "CooperativeInvoiceRule" ADD CONSTRAINT "CooperativeInvoiceRule_cooperativeId_fkey" FOREIGN KEY ("cooperativeId") REFERENCES "Cooperative"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CooperativeInvoiceRule" ADD CONSTRAINT "CooperativeInvoiceRule_memberId_fkey" FOREIGN KEY ("memberId") REFERENCES "Driver"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "CooperativeInvoiceRule" ADD CONSTRAINT "CooperativeInvoiceRule_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "CooperativeCustomer"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "CooperativeInvoiceExecution" ADD CONSTRAINT "CooperativeInvoiceExecution_ruleId_fkey" FOREIGN KEY ("ruleId") REFERENCES "CooperativeInvoiceRule"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CooperativeInvoiceExecution" ADD CONSTRAINT "CooperativeInvoiceExecution_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "CooperativeMemberInvoice"("id") ON DELETE SET NULL ON UPDATE CASCADE;
