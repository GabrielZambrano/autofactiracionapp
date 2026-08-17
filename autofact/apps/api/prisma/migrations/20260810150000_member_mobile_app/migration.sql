ALTER TYPE "Role" ADD VALUE IF NOT EXISTS 'MEMBER';

ALTER TABLE "User" ADD COLUMN "driverId" TEXT;
CREATE UNIQUE INDEX "User_driverId_key" ON "User"("driverId");
ALTER TABLE "User" ADD CONSTRAINT "User_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "Driver"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "DriverCustomer" (
  "id" TEXT NOT NULL,
  "driverId" TEXT NOT NULL,
  "identification" TEXT NOT NULL,
  "legalName" TEXT NOT NULL,
  "email" TEXT,
  "address" TEXT,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "DriverCustomer_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "DriverCustomer_driverId_identification_key" ON "DriverCustomer"("driverId", "identification");
CREATE INDEX "DriverCustomer_driverId_legalName_idx" ON "DriverCustomer"("driverId", "legalName");
ALTER TABLE "DriverCustomer" ADD CONSTRAINT "DriverCustomer_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "Driver"("id") ON DELETE CASCADE ON UPDATE CASCADE;
