ALTER TYPE "PortalSyncEntityType" ADD VALUE IF NOT EXISTS 'TREASURY';
ALTER TYPE "PortalSyncEntityType" ADD VALUE IF NOT EXISTS 'TREASURY_ACCOUNT';

ALTER TABLE "CompanyExpenseRecord"
  ADD COLUMN "paymentMethod" TEXT,
  ADD COLUMN "paymentReference" TEXT,
  ADD COLUMN "paymentDate" TIMESTAMP(3),
  ADD COLUMN "dueAt" TIMESTAMP(3);

-- Historical portal expenses require an explicit review; no payment method is inferred.
UPDATE "CompanyExpenseRecord" SET "paymentMethod" = 'UNCLASSIFIED' WHERE "paymentMethod" IS NULL;
ALTER TABLE "CompanyExpenseRecord" ALTER COLUMN "paymentMethod" SET NOT NULL;

ALTER TABLE "CompanyAccountEntry" ADD COLUMN "paymentMethod" TEXT;

CREATE TABLE "CompanyTreasuryAccount" (
  "id" TEXT NOT NULL,
  "sharedId" TEXT NOT NULL,
  "cooperativeId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "accountType" TEXT NOT NULL,
  "bankName" TEXT,
  "accountNumberMasked" TEXT,
  "isDefault" BOOLEAN NOT NULL DEFAULT false,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "origin" "PortalSyncOrigin" NOT NULL DEFAULT 'COMPANY_PORTAL',
  "syncState" "PortalSyncState" NOT NULL DEFAULT 'PENDING',
  "syncError" TEXT,
  "syncedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "CompanyTreasuryAccount_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CompanyTreasuryMovement" (
  "id" TEXT NOT NULL,
  "sharedId" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "cooperativeId" TEXT NOT NULL,
  "treasuryAccountId" TEXT,
  "companyExpenseId" TEXT,
  "accountPaymentId" TEXT,
  "accountType" TEXT NOT NULL,
  "direction" TEXT NOT NULL,
  "paymentMethod" TEXT NOT NULL,
  "amountCents" INTEGER NOT NULL,
  "movementAt" TIMESTAMP(3) NOT NULL,
  "reference" TEXT,
  "description" TEXT NOT NULL,
  "origin" "PortalSyncOrigin" NOT NULL DEFAULT 'COMPANY_PORTAL',
  "syncState" "PortalSyncState" NOT NULL DEFAULT 'PENDING',
  "syncError" TEXT,
  "syncedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "CompanyTreasuryMovement_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "CompanyTreasuryMovement_sharedId_key" ON "CompanyTreasuryMovement"("sharedId");
CREATE UNIQUE INDEX "CompanyTreasuryMovement_idempotencyKey_key" ON "CompanyTreasuryMovement"("idempotencyKey");
CREATE UNIQUE INDEX "CompanyTreasuryMovement_companyExpenseId_key" ON "CompanyTreasuryMovement"("companyExpenseId");
CREATE UNIQUE INDEX "CompanyTreasuryMovement_accountPaymentId_key" ON "CompanyTreasuryMovement"("accountPaymentId");
CREATE INDEX "CompanyTreasuryMovement_cooperativeId_movementAt_idx" ON "CompanyTreasuryMovement"("cooperativeId", "movementAt");
CREATE INDEX "CompanyTreasuryMovement_cooperativeId_accountType_direction_idx" ON "CompanyTreasuryMovement"("cooperativeId", "accountType", "direction");
CREATE INDEX "CompanyTreasuryMovement_cooperativeId_syncState_idx" ON "CompanyTreasuryMovement"("cooperativeId", "syncState");
CREATE UNIQUE INDEX "CompanyTreasuryAccount_sharedId_key" ON "CompanyTreasuryAccount"("sharedId");
CREATE UNIQUE INDEX "CompanyTreasuryAccount_cooperativeId_name_key" ON "CompanyTreasuryAccount"("cooperativeId", "name");
CREATE INDEX "CompanyTreasuryAccount_cooperativeId_accountType_active_idx" ON "CompanyTreasuryAccount"("cooperativeId", "accountType", "active");
CREATE INDEX "CompanyTreasuryAccount_cooperativeId_syncState_idx" ON "CompanyTreasuryAccount"("cooperativeId", "syncState");

ALTER TABLE "CompanyTreasuryMovement" ADD CONSTRAINT "CompanyTreasuryMovement_cooperativeId_fkey" FOREIGN KEY ("cooperativeId") REFERENCES "Cooperative"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CompanyTreasuryMovement" ADD CONSTRAINT "CompanyTreasuryMovement_treasuryAccountId_fkey" FOREIGN KEY ("treasuryAccountId") REFERENCES "CompanyTreasuryAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "CompanyTreasuryMovement" ADD CONSTRAINT "CompanyTreasuryMovement_companyExpenseId_fkey" FOREIGN KEY ("companyExpenseId") REFERENCES "CompanyExpenseRecord"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CompanyTreasuryMovement" ADD CONSTRAINT "CompanyTreasuryMovement_accountPaymentId_fkey" FOREIGN KEY ("accountPaymentId") REFERENCES "CompanyAccountPayment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CompanyTreasuryAccount" ADD CONSTRAINT "CompanyTreasuryAccount_cooperativeId_fkey" FOREIGN KEY ("cooperativeId") REFERENCES "Cooperative"("id") ON DELETE CASCADE ON UPDATE CASCADE;
