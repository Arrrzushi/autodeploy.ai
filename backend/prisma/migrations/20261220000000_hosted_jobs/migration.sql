-- CreateTable
CREATE TABLE "hosted_jobs" (
    "runId" TEXT NOT NULL,
    "visitor" TEXT NOT NULL,
    "sample" TEXT,
    "request" JSONB NOT NULL,
    "githubRunId" BIGINT,
    "tokenHash" TEXT,
    "seq" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 1,
    "step" INTEGER NOT NULL DEFAULT 0,
    "progress" DOUBLE PRECISION,
    "logLines" INTEGER NOT NULL DEFAULT 0,
    "failedReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "claimedAt" TIMESTAMP(3),
    "seenAt" TIMESTAMP(3),
    "deadline" TIMESTAMP(3) NOT NULL,
    "endedAt" TIMESTAMP(3),

    CONSTRAINT "hosted_jobs_pkey" PRIMARY KEY ("runId")
);

-- CreateTable
CREATE TABLE "hosted_logs" (
    "runId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "lines" JSONB NOT NULL,

    CONSTRAINT "hosted_logs_pkey" PRIMARY KEY ("runId","seq")
);

-- CreateTable
CREATE TABLE "hosted_screenshots" (
    "runId" TEXT NOT NULL,
    "png" BYTEA NOT NULL,

    CONSTRAINT "hosted_screenshots_pkey" PRIMARY KEY ("runId")
);

-- CreateIndex
CREATE INDEX "hosted_jobs_createdAt_idx" ON "hosted_jobs"("createdAt");

-- CreateIndex
CREATE INDEX "hosted_jobs_endedAt_idx" ON "hosted_jobs"("endedAt");

-- AddForeignKey
ALTER TABLE "hosted_jobs" ADD CONSTRAINT "hosted_jobs_runId_fkey" FOREIGN KEY ("runId") REFERENCES "runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hosted_logs" ADD CONSTRAINT "hosted_logs_runId_fkey" FOREIGN KEY ("runId") REFERENCES "hosted_jobs"("runId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hosted_screenshots" ADD CONSTRAINT "hosted_screenshots_runId_fkey" FOREIGN KEY ("runId") REFERENCES "hosted_jobs"("runId") ON DELETE CASCADE ON UPDATE CASCADE;

