CREATE TYPE "ProductEngagementKind" AS ENUM ('VIEW', 'ADD_TO_CART');

CREATE TABLE "ProductEngagement" (
    "productId" TEXT NOT NULL,
    "buyerId" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "kind" "ProductEngagementKind" NOT NULL,
    CONSTRAINT "ProductEngagement_pkey" PRIMARY KEY ("productId", "day", "kind", "buyerId"),
    CONSTRAINT "ProductEngagement_productId_fkey" FOREIGN KEY ("productId")
        REFERENCES "Product" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ProductEngagement_buyerId_fkey" FOREIGN KEY ("buyerId")
        REFERENCES "Company" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "ProductEngagement_buyerId_idx" ON "ProductEngagement" ("buyerId");
