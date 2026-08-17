-- Automatic billing is configured per individual member. Legacy company-wide
-- rules are paused so they cannot emit for every active member.
UPDATE "BillingRule"
SET "active" = false, "pausedAt" = COALESCE("pausedAt", CURRENT_TIMESTAMP)
WHERE "active" = true;

CREATE TABLE "DriverBillingRule" (
  "id" TEXT NOT NULL,
  "cooperativeId" TEXT NOT NULL,
  "driverId" TEXT NOT NULL,
  "weekdays" INTEGER[],
  "localTime" TEXT NOT NULL,
  "timezone" TEXT NOT NULL DEFAULT 'America/Guayaquil',
  "amountCents" INTEGER NOT NULL,
  "vatBps" INTEGER NOT NULL,
  "description" TEXT NOT NULL,
  "environment" "Environment" NOT NULL DEFAULT 'TESTING',
  "buyerMode" TEXT NOT NULL DEFAULT 'COOPERATIVE',
  "repeatWeekly" BOOLEAN NOT NULL DEFAULT true,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "pausedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "DriverBillingRule_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "DriverBillingExecution" (
  "id" TEXT NOT NULL,
  "ruleId" TEXT NOT NULL,
  "driverId" TEXT NOT NULL,
  "scheduledFor" TIMESTAMP(3) NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "status" "ExecutionStatus" NOT NULL DEFAULT 'SCHEDULED',
  "blockReason" TEXT,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "invoiceId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "DriverBillingExecution_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "DriverBillingRule_driverId_key" ON "DriverBillingRule"("driverId");
CREATE INDEX "DriverBillingRule_cooperativeId_active_idx" ON "DriverBillingRule"("cooperativeId", "active");
CREATE UNIQUE INDEX "DriverBillingExecution_idempotencyKey_key" ON "DriverBillingExecution"("idempotencyKey");
CREATE UNIQUE INDEX "DriverBillingExecution_invoiceId_key" ON "DriverBillingExecution"("invoiceId");
CREATE INDEX "DriverBillingExecution_scheduledFor_status_idx" ON "DriverBillingExecution"("scheduledFor", "status");

ALTER TABLE "DriverBillingRule" ADD CONSTRAINT "DriverBillingRule_cooperativeId_fkey" FOREIGN KEY ("cooperativeId") REFERENCES "Cooperative"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DriverBillingRule" ADD CONSTRAINT "DriverBillingRule_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "Driver"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DriverBillingExecution" ADD CONSTRAINT "DriverBillingExecution_ruleId_fkey" FOREIGN KEY ("ruleId") REFERENCES "DriverBillingRule"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DriverBillingExecution" ADD CONSTRAINT "DriverBillingExecution_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "Driver"("id") ON DELETE CASCADE ON UPDATE CASCADE;
