-- AlterTable
ALTER TABLE "Product" ADD COLUMN "marketplaceRejectedAt" TIMESTAMP(3),
ADD COLUMN "marketplaceRejectionReason" TEXT;
