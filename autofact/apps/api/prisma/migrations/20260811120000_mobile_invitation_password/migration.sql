ALTER TABLE "User" ADD COLUMN "pendingPasswordHash" TEXT;
ALTER TABLE "User" ADD COLUMN "pendingPasswordExpiresAt" TIMESTAMP(3);
