ALTER TABLE "Product"
ADD COLUMN "marketplacePreviousRejectedAt" TIMESTAMP(3),
ADD COLUMN "marketplacePreviousRejectionReason" TEXT,
ADD COLUMN "marketplaceResubmittedAt" TIMESTAMP(3);
