CREATE TABLE "MarketplaceStockCheck" (
    "connectionId" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT false,
    "intervalMinutes" INTEGER NOT NULL DEFAULT 60,
    "nextCheckAt" TIMESTAMP(3),
    "lastCheckedAt" TIMESTAMP(3),
    "lockToken" TEXT,
    "lockExpiresAt" TIMESTAMP(3),

    CONSTRAINT "MarketplaceStockCheck_pkey" PRIMARY KEY ("connectionId")
);

CREATE INDEX "MarketplaceStockCheck_isActive_nextCheckAt_idx"
ON "MarketplaceStockCheck" ("isActive", "nextCheckAt");

ALTER TABLE "MarketplaceStockCheck"
ADD CONSTRAINT "MarketplaceStockCheck_connectionId_fkey"
FOREIGN KEY ("connectionId") REFERENCES "MarketplaceConnection" ("id")
ON DELETE CASCADE ON UPDATE CASCADE;
