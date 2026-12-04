CREATE TABLE IF NOT EXISTS "NicheScan" (
  "id" TEXT NOT NULL,
  "country" TEXT NOT NULL,
  "currency" TEXT NOT NULL,
  "marketplace" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'RUNNING',
  "error" TEXT,
  "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "finishedAt" TIMESTAMP(3),
  CONSTRAINT "NicheScan_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "NicheObservation" (
  "id" TEXT NOT NULL,
  "scanId" TEXT NOT NULL,
  "niche" TEXT NOT NULL,
  "productIdea" TEXT NOT NULL,
  "searchPhrase" TEXT NOT NULL,
  "score" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "averageInterest" DOUBLE PRECISION,
  "growthPct" DOUBLE PRECISION,
  "supplierCount" INTEGER NOT NULL DEFAULT 0,
  "soldComparableCount" INTEGER NOT NULL DEFAULT 0,
  "averageSoldPrice" DOUBLE PRECISION,
  "competitorSignals" INTEGER NOT NULL DEFAULT 0,
  "saturationLevel" TEXT NOT NULL,
  "confidence" JSONB,
  "evidence" JSONB,
  "observedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "NicheObservation_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "NicheScan_startedAt_idx" ON "NicheScan"("startedAt");
CREATE INDEX IF NOT EXISTS "NicheScan_country_marketplace_idx" ON "NicheScan"("country", "marketplace");
CREATE INDEX IF NOT EXISTS "NicheObservation_scanId_idx" ON "NicheObservation"("scanId");
CREATE INDEX IF NOT EXISTS "NicheObservation_niche_idx" ON "NicheObservation"("niche");
CREATE INDEX IF NOT EXISTS "NicheObservation_observedAt_idx" ON "NicheObservation"("observedAt");

DO $$ BEGIN
  ALTER TABLE "NicheObservation" ADD CONSTRAINT "NicheObservation_scanId_fkey"
    FOREIGN KEY ("scanId") REFERENCES "NicheScan"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
