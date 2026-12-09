-- AlterTable
ALTER TABLE "connections" ADD COLUMN     "capabilities" JSONB,
ADD COLUMN     "capabilities_reported_at" TIMESTAMPTZ(3);
