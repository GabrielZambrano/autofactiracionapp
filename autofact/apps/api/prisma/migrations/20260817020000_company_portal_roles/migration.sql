CREATE TYPE "CompanyPortalRole" AS ENUM ('COMPANY_ADMIN', 'SALES', 'PURCHASES', 'TREASURY', 'ACCOUNTANT', 'READ_ONLY');

ALTER TABLE "CooperativeAssignment" ADD COLUMN "companyPortalRole" "CompanyPortalRole";

-- Existing company portal accounts retain their current full access.
UPDATE "CooperativeAssignment" AS assignment
SET "companyPortalRole" = 'COMPANY_ADMIN'
FROM "User" AS app_user
WHERE assignment."userId" = app_user."id"
  AND app_user."role" = 'OPERATOR'
  AND app_user."email" LIKE '%@company.local';
