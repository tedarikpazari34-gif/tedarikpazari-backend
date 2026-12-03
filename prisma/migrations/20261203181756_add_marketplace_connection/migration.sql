-- CreateEnum
CREATE TYPE "MarketplaceProvider" AS ENUM ('TRENDYOL', 'N11', 'AMAZON');

-- CreateTable
CREATE TABLE "MarketplaceConnection" (
    "id" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "provider" "MarketplaceProvider" NOT NULL,
    "externalStoreId" TEXT NOT NULL,
    "encryptedCredentials" TEXT NOT NULL,
    "isEnabled" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketplaceConnection_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MarketplaceConnection_sellerId_provider_externalStoreId_key" ON "MarketplaceConnection"("sellerId", "provider", "externalStoreId");

-- AddForeignKey
ALTER TABLE "MarketplaceConnection" ADD CONSTRAINT "MarketplaceConnection_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
