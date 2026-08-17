ALTER TYPE "PortalSyncEntityType" ADD VALUE IF NOT EXISTS 'ACCOUNT';
ALTER TYPE "PortalSyncEntityType" ADD VALUE IF NOT EXISTS 'PAYMENT';

CREATE TYPE "CompanyAccountDirection" AS ENUM ('RECEIVABLE', 'PAYABLE');
CREATE TYPE "CompanyAccountSourceType" AS ENUM ('AUTOFACT_SALE', 'AUTOFACT_PURCHASE', 'PORTAL_EXPENSE');
CREATE TYPE "CompanyAccountStatus" AS ENUM ('OPEN', 'PARTIAL', 'PAID');

CREATE TABLE "CompanyAccountEntry" (
    "id" TEXT NOT NULL,
    "sharedId" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "direction" "CompanyAccountDirection" NOT NULL,
    "sourceType" "CompanyAccountSourceType" NOT NULL,
    "cooperativeInvoiceId" TEXT,
    "cooperativeExpenseId" TEXT,
    "companyExpenseId" TEXT,
    "counterpartyIdentification" TEXT,
    "counterpartyName" TEXT NOT NULL,
    "documentNumber" TEXT NOT NULL,
    "description" TEXT,
    "issuedAt" TIMESTAMP(3) NOT NULL,
    "dueAt" TIMESTAMP(3),
    "totalCents" INTEGER NOT NULL,
    "paidCents" INTEGER NOT NULL DEFAULT 0,
    "status" "CompanyAccountStatus" NOT NULL DEFAULT 'OPEN',
    "origin" "PortalSyncOrigin" NOT NULL DEFAULT 'AUTOFACT',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CompanyAccountEntry_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CompanyAccountPayment" (
    "id" TEXT NOT NULL,
    "sharedId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "accountEntryId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "paidAt" TIMESTAMP(3) NOT NULL,
    "method" TEXT NOT NULL,
    "reference" TEXT,
    "note" TEXT,
    "origin" "PortalSyncOrigin" NOT NULL DEFAULT 'COMPANY_PORTAL',
    "syncState" "PortalSyncState" NOT NULL DEFAULT 'PENDING',
    "syncError" TEXT,
    "syncedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CompanyAccountPayment_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "CompanyAccountEntry_sharedId_key" ON "CompanyAccountEntry"("sharedId");
CREATE UNIQUE INDEX "CompanyAccountEntry_cooperativeInvoiceId_key" ON "CompanyAccountEntry"("cooperativeInvoiceId");
CREATE UNIQUE INDEX "CompanyAccountEntry_cooperativeExpenseId_key" ON "CompanyAccountEntry"("cooperativeExpenseId");
CREATE UNIQUE INDEX "CompanyAccountEntry_companyExpenseId_key" ON "CompanyAccountEntry"("companyExpenseId");
CREATE INDEX "CompanyAccountEntry_cooperativeId_direction_status_idx" ON "CompanyAccountEntry"("cooperativeId", "direction", "status");
CREATE INDEX "CompanyAccountEntry_cooperativeId_dueAt_idx" ON "CompanyAccountEntry"("cooperativeId", "dueAt");
CREATE INDEX "CompanyAccountEntry_cooperativeId_issuedAt_idx" ON "CompanyAccountEntry"("cooperativeId", "issuedAt");
CREATE UNIQUE INDEX "CompanyAccountPayment_sharedId_key" ON "CompanyAccountPayment"("sharedId");
CREATE UNIQUE INDEX "CompanyAccountPayment_idempotencyKey_key" ON "CompanyAccountPayment"("idempotencyKey");
CREATE INDEX "CompanyAccountPayment_cooperativeId_paidAt_idx" ON "CompanyAccountPayment"("cooperativeId", "paidAt");
CREATE INDEX "CompanyAccountPayment_cooperativeId_syncState_idx" ON "CompanyAccountPayment"("cooperativeId", "syncState");
CREATE INDEX "CompanyAccountPayment_accountEntryId_paidAt_idx" ON "CompanyAccountPayment"("accountEntryId", "paidAt");

ALTER TABLE "CompanyAccountEntry" ADD CONSTRAINT "CompanyAccountEntry_cooperativeId_fkey" FOREIGN KEY ("cooperativeId") REFERENCES "Cooperative"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CompanyAccountEntry" ADD CONSTRAINT "CompanyAccountEntry_cooperativeInvoiceId_fkey" FOREIGN KEY ("cooperativeInvoiceId") REFERENCES "CooperativeMemberInvoice"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "CompanyAccountEntry" ADD CONSTRAINT "CompanyAccountEntry_cooperativeExpenseId_fkey" FOREIGN KEY ("cooperativeExpenseId") REFERENCES "CooperativeExpense"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "CompanyAccountEntry" ADD CONSTRAINT "CompanyAccountEntry_companyExpenseId_fkey" FOREIGN KEY ("companyExpenseId") REFERENCES "CompanyExpenseRecord"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "CompanyAccountPayment" ADD CONSTRAINT "CompanyAccountPayment_cooperativeId_fkey" FOREIGN KEY ("cooperativeId") REFERENCES "Cooperative"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CompanyAccountPayment" ADD CONSTRAINT "CompanyAccountPayment_accountEntryId_fkey" FOREIGN KEY ("accountEntryId") REFERENCES "CompanyAccountEntry"("id") ON DELETE CASCADE ON UPDATE CASCADE;
