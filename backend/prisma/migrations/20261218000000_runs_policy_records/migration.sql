-- Version 1 stored projects and simulated deployments. Nothing in those tables
-- can be turned into a run with evidence, so they are renamed and left alone.
-- A new database has nothing in them, so there they are dropped.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "projects") OR EXISTS (SELECT 1 FROM "deployments") THEN
    ALTER TABLE "deployments" RENAME TO "v1_deployments";
    ALTER TABLE "projects" RENAME TO "v1_projects";
  ELSE
    DROP TABLE "deployments";
    DROP TABLE "projects";
  END IF;
END $$;

-- CreateTable
CREATE TABLE "runs" (
    "id" TEXT NOT NULL,
    "repoName" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL,
    "data" JSONB NOT NULL,

    CONSTRAINT "runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "records" (
    "runId" TEXT NOT NULL,
    "envelope" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "records_pkey" PRIMARY KEY ("runId")
);

-- CreateTable
CREATE TABLE "policy_versions" (
    "id" SERIAL NOT NULL,
    "data" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "policy_versions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "runs_createdAt_idx" ON "runs"("createdAt");

-- CreateIndex
CREATE INDEX "runs_status_idx" ON "runs"("status");

-- AddForeignKey
ALTER TABLE "records" ADD CONSTRAINT "records_runId_fkey" FOREIGN KEY ("runId") REFERENCES "runs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
