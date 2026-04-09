-- AlterTable
ALTER TABLE "salon_services" ADD COLUMN     "external_account_id" TEXT;

-- RenameIndex
ALTER INDEX "salon_services_external_service_idempotency" RENAME TO "salon_services_salon_id_provider_external_service_id_key";
