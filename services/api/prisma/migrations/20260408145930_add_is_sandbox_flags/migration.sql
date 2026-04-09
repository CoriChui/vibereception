-- AlterTable
ALTER TABLE "bookings" ADD COLUMN     "is_sandbox" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "conversations" ADD COLUMN     "is_sandbox" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "customers" ADD COLUMN     "is_sandbox" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE INDEX "bookings_salon_id_is_sandbox_idx" ON "bookings"("salon_id", "is_sandbox");

-- CreateIndex
CREATE INDEX "conversations_salon_id_is_sandbox_idx" ON "conversations"("salon_id", "is_sandbox");

-- CreateIndex
CREATE INDEX "customers_salon_id_is_sandbox_idx" ON "customers"("salon_id", "is_sandbox");
