CREATE TYPE "PortalSyncOrigin" AS ENUM ('AUTOFACT', 'COMPANY_PORTAL');
CREATE TYPE "PortalSyncState" AS ENUM ('PENDING', 'PROCESSING', 'SYNCED', 'ERROR');
CREATE TYPE "PortalSyncEntityType" AS ENUM ('PROVIDER', 'EXPENSE', 'SALE');
CREATE TYPE "ExpenseDocumentType" AS ENUM ('INVOICE', 'OTHER_VALID_DOCUMENT', 'NO_DOCUMENT');

CREATE TABLE "CompanySupplier" (
    "id" TEXT NOT NULL,
    "sharedId" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "identification" TEXT NOT NULL,
    "legalName" TEXT NOT NULL,
    "email" TEXT,
    "address" TEXT,
    "phone" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "origin" "PortalSyncOrigin" NOT NULL DEFAULT 'COMPANY_PORTAL',
    "syncState" "PortalSyncState" NOT NULL DEFAULT 'PENDING',
    "syncError" TEXT,
    "syncedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CompanySupplier_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CompanyExpenseRecord" (
    "id" TEXT NOT NULL,
    "sharedId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "supplierId" TEXT,
    "cooperativeExpenseId" TEXT,
    "documentType" "ExpenseDocumentType" NOT NULL,
    "documentNumber" TEXT,
    "accessKey" TEXT,
    "issuedAt" TIMESTAMP(3) NOT NULL,
    "description" TEXT NOT NULL,
    "subtotalCents" INTEGER NOT NULL,
    "vatCents" INTEGER NOT NULL,
    "totalCents" INTEGER NOT NULL,
    "reason" TEXT,
    "responsible" TEXT,
    "evidenceName" TEXT,
    "evidenceMime" TEXT,
    "evidenceSha256" TEXT,
    "evidence" BYTEA,
    "origin" "PortalSyncOrigin" NOT NULL DEFAULT 'COMPANY_PORTAL',
    "syncState" "PortalSyncState" NOT NULL DEFAULT 'PENDING',
    "syncError" TEXT,
    "syncedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CompanyExpenseRecord_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "PortalSyncOperation" (
    "id" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "sharedId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "origin" "PortalSyncOrigin" NOT NULL,
    "entityType" "PortalSyncEntityType" NOT NULL,
    "entityId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "state" "PortalSyncState" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 3,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lockedAt" TIMESTAMP(3),
    "processedAt" TIMESTAMP(3),
    "lastError" TEXT,
    "payload" JSONB,
    "result" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PortalSyncOperation_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "CompanySupplier_sharedId_key" ON "CompanySupplier"("sharedId");
CREATE UNIQUE INDEX "CompanySupplier_cooperativeId_identification_key" ON "CompanySupplier"("cooperativeId", "identification");
CREATE INDEX "CompanySupplier_cooperativeId_legalName_idx" ON "CompanySupplier"("cooperativeId", "legalName");
CREATE INDEX "CompanySupplier_cooperativeId_syncState_idx" ON "CompanySupplier"("cooperativeId", "syncState");
CREATE UNIQUE INDEX "CompanyExpenseRecord_sharedId_key" ON "CompanyExpenseRecord"("sharedId");
CREATE UNIQUE INDEX "CompanyExpenseRecord_idempotencyKey_key" ON "CompanyExpenseRecord"("idempotencyKey");
CREATE UNIQUE INDEX "CompanyExpenseRecord_cooperativeExpenseId_key" ON "CompanyExpenseRecord"("cooperativeExpenseId");
CREATE UNIQUE INDEX "CompanyExpenseRecord_accessKey_key" ON "CompanyExpenseRecord"("accessKey");
CREATE INDEX "CompanyExpenseRecord_cooperativeId_issuedAt_idx" ON "CompanyExpenseRecord"("cooperativeId", "issuedAt");
CREATE INDEX "CompanyExpenseRecord_cooperativeId_syncState_idx" ON "CompanyExpenseRecord"("cooperativeId", "syncState");
CREATE UNIQUE INDEX "PortalSyncOperation_idempotencyKey_key" ON "PortalSyncOperation"("idempotencyKey");
CREATE INDEX "PortalSyncOperation_cooperativeId_entityType_sharedId_action_idx" ON "PortalSyncOperation"("cooperativeId", "entityType", "sharedId", "action");
CREATE INDEX "PortalSyncOperation_state_nextAttemptAt_idx" ON "PortalSyncOperation"("state", "nextAttemptAt");
CREATE INDEX "PortalSyncOperation_cooperativeId_createdAt_idx" ON "PortalSyncOperation"("cooperativeId", "createdAt");

ALTER TABLE "CompanySupplier" ADD CONSTRAINT "CompanySupplier_cooperativeId_fkey" FOREIGN KEY ("cooperativeId") REFERENCES "Cooperative"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CompanyExpenseRecord" ADD CONSTRAINT "CompanyExpenseRecord_cooperativeId_fkey" FOREIGN KEY ("cooperativeId") REFERENCES "Cooperative"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CompanyExpenseRecord" ADD CONSTRAINT "CompanyExpenseRecord_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "CompanySupplier"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "CompanyExpenseRecord" ADD CONSTRAINT "CompanyExpenseRecord_cooperativeExpenseId_fkey" FOREIGN KEY ("cooperativeExpenseId") REFERENCES "CooperativeExpense"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "PortalSyncOperation" ADD CONSTRAINT "PortalSyncOperation_cooperativeId_fkey" FOREIGN KEY ("cooperativeId") REFERENCES "Cooperative"("id") ON DELETE CASCADE ON UPDATE CASCADE;
