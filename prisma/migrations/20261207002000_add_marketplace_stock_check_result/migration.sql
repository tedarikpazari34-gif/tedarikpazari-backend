ALTER TABLE "MarketplaceStockCheck"
ADD COLUMN "lastAttemptAt" TIMESTAMP(3),
ADD COLUMN "lastErrorCode" TEXT,
ADD COLUMN "lastResult" JSONB;
