-- Add provider + external_service_id columns to salon_services so services
-- imported from an external catalog (Calendly event types, Square catalog
-- items) can be routed by provider-native ID instead of name-matching.
-- Null for manually-created services and for providers without a catalog
-- (Google Calendar, Apple Calendar, Fresha, Built-in).
ALTER TABLE "salon_services"
  ADD COLUMN "provider" "booking_provider",
  ADD COLUMN "external_service_id" TEXT;

-- Idempotency guard so re-running the import flow updates rather than
-- duplicates. Partial-unique semantics: the index only fires when both
-- provider AND external_service_id are non-null — manual rows (both null)
-- are exempt, so salons can have many manual services without collisions.
CREATE UNIQUE INDEX "salon_services_external_service_idempotency"
  ON "salon_services" ("salon_id", "provider", "external_service_id")
  WHERE "provider" IS NOT NULL AND "external_service_id" IS NOT NULL;
