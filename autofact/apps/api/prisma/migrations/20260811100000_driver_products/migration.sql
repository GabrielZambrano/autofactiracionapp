CREATE TABLE "DriverProduct" (
  "id" TEXT NOT NULL,
  "driverId" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "unitPriceCents" INTEGER NOT NULL,
  "vatBps" INTEGER NOT NULL DEFAULT 0,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "DriverProduct_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "DriverProduct_driverId_code_key" ON "DriverProduct"("driverId", "code");
CREATE INDEX "DriverProduct_driverId_name_idx" ON "DriverProduct"("driverId", "name");
ALTER TABLE "DriverProduct" ADD CONSTRAINT "DriverProduct_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "Driver"("id") ON DELETE CASCADE ON UPDATE CASCADE;
