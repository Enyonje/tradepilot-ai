-- CreateTable
CREATE TABLE "FulfillmentOrder" (
    "id" TEXT NOT NULL,
    "wooOrderId" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "cjOrderId" TEXT,
    "cjOrderNumber" TEXT,
    "trackingNumber" TEXT,
    "logisticName" TEXT,
    "orderTotal" DOUBLE PRECISION NOT NULL,
    "currency" TEXT NOT NULL,
    "cjCostUsd" DOUBLE PRECISION,
    "estNetUsd" DOUBLE PRECISION,
    "error" TEXT,
    "details" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FulfillmentOrder_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "FulfillmentOrder_wooOrderId_key" ON "FulfillmentOrder"("wooOrderId");

-- CreateIndex
CREATE INDEX "FulfillmentOrder_status_idx" ON "FulfillmentOrder"("status");

-- CreateIndex
CREATE INDEX "FulfillmentOrder_createdAt_idx" ON "FulfillmentOrder"("createdAt");
