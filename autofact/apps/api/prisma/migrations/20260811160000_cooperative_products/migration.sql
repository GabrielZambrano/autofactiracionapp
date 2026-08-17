CREATE TABLE "CooperativeProduct" (
  "id" TEXT NOT NULL,
  "cooperativeId" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "unitPriceCents" INTEGER NOT NULL,
  "vatBps" INTEGER NOT NULL DEFAULT 0,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "CooperativeProduct_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "CooperativeProduct_cooperativeId_code_key" ON "CooperativeProduct"("cooperativeId", "code");
CREATE INDEX "CooperativeProduct_cooperativeId_name_idx" ON "CooperativeProduct"("cooperativeId", "name");
ALTER TABLE "CooperativeProduct" ADD CONSTRAINT "CooperativeProduct_cooperativeId_fkey" FOREIGN KEY ("cooperativeId") REFERENCES "Cooperative"("id") ON DELETE CASCADE ON UPDATE CASCADE;
