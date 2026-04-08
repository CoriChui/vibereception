-- CreateEnum
CREATE TYPE "booking_provider" AS ENUM ('CALENDLY', 'GOOGLE_CALENDAR', 'SQUARE', 'APPLE_CALENDAR', 'BUILT_IN');

-- CreateEnum
CREATE TYPE "booking_connection_status" AS ENUM ('ACTIVE', 'EXPIRED', 'REVOKED');

-- CreateEnum
CREATE TYPE "booking_status" AS ENUM ('PENDING', 'CONFIRMED', 'CANCELLED', 'COMPLETED', 'NO_SHOW');

-- CreateEnum
CREATE TYPE "booking_created_via" AS ENUM ('AI_BOT', 'MANUAL', 'PROVIDER_SYNC', 'IMPORTED');

-- CreateEnum
CREATE TYPE "import_job_source" AS ENUM ('CALENDLY_API', 'GOOGLE_CALENDAR_API', 'SQUARE_API', 'APPLE_CALDAV', 'SMART_IMPORT_CSV', 'SMART_IMPORT_XLSX', 'SMART_IMPORT_PDF', 'SMART_IMPORT_IMAGE', 'SMART_IMPORT_PASTE');

-- CreateEnum
CREATE TYPE "import_job_status" AS ENUM ('PENDING', 'RUNNING', 'AWAITING_PREVIEW', 'COMPLETED', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "custom_integration_request_status" AS ENUM ('REQUESTED', 'IN_PROGRESS', 'FULFILLED', 'DECLINED');

-- AlterTable
ALTER TABLE "salons" ADD COLUMN     "active_booking_provider" "booking_provider" NOT NULL DEFAULT 'BUILT_IN';

-- CreateTable
CREATE TABLE "booking_connections" (
    "id" TEXT NOT NULL,
    "salon_id" TEXT NOT NULL,
    "provider" "booking_provider" NOT NULL,
    "status" "booking_connection_status" NOT NULL DEFAULT 'ACTIVE',
    "external_account_id" TEXT,
    "external_display_name" TEXT,
    "encrypted_access_token" TEXT NOT NULL,
    "encrypted_refresh_token" TEXT,
    "token_expires_at" TIMESTAMPTZ,
    "config" JSONB,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "booking_connections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bookings" (
    "id" TEXT NOT NULL,
    "salon_id" TEXT NOT NULL,
    "customer_id" TEXT,
    "provider" "booking_provider",
    "external_booking_id" TEXT,
    "service_id" TEXT,
    "service_name" TEXT NOT NULL,
    "duration_minutes" INTEGER NOT NULL,
    "start_time" TIMESTAMPTZ NOT NULL,
    "end_time" TIMESTAMPTZ NOT NULL,
    "status" "booking_status" NOT NULL DEFAULT 'CONFIRMED',
    "created_via" "booking_created_via" NOT NULL DEFAULT 'AI_BOT',
    "notes" TEXT,
    "conversation_id" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "bookings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customers" (
    "id" TEXT NOT NULL,
    "salon_id" TEXT NOT NULL,
    "name" TEXT,
    "phone" TEXT,
    "email" TEXT,
    "instagram_id" TEXT,
    "provider" "booking_provider",
    "external_id" TEXT,
    "dedupe_key" TEXT,
    "attributes" JSONB,
    "first_seen_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "customers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "import_jobs" (
    "id" TEXT NOT NULL,
    "salon_id" TEXT NOT NULL,
    "source" "import_job_source" NOT NULL,
    "status" "import_job_status" NOT NULL DEFAULT 'PENDING',
    "total_records" INTEGER NOT NULL DEFAULT 0,
    "processed_records" INTEGER NOT NULL DEFAULT 0,
    "staged_data" JSONB,
    "error_message" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "completed_at" TIMESTAMPTZ,

    CONSTRAINT "import_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "custom_integration_requests" (
    "id" TEXT NOT NULL,
    "salon_id" TEXT NOT NULL,
    "requested_system" TEXT NOT NULL,
    "status" "custom_integration_request_status" NOT NULL DEFAULT 'REQUESTED',
    "notes" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "custom_integration_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "booking_connections_salon_id_key" ON "booking_connections"("salon_id");

-- CreateIndex
CREATE INDEX "booking_connections_provider_idx" ON "booking_connections"("provider");

-- CreateIndex
CREATE INDEX "bookings_salon_id_start_time_idx" ON "bookings"("salon_id", "start_time");

-- CreateIndex
CREATE INDEX "bookings_salon_id_status_idx" ON "bookings"("salon_id", "status");

-- CreateIndex
CREATE INDEX "bookings_customer_id_idx" ON "bookings"("customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "bookings_salon_id_start_time_service_name_key" ON "bookings"("salon_id", "start_time", "service_name");

-- CreateIndex
CREATE UNIQUE INDEX "bookings_salon_id_provider_external_booking_id_key" ON "bookings"("salon_id", "provider", "external_booking_id");

-- CreateIndex
CREATE INDEX "customers_salon_id_dedupe_key_idx" ON "customers"("salon_id", "dedupe_key");

-- CreateIndex
CREATE INDEX "customers_salon_id_last_seen_at_idx" ON "customers"("salon_id", "last_seen_at");

-- CreateIndex
CREATE UNIQUE INDEX "customers_salon_id_provider_external_id_key" ON "customers"("salon_id", "provider", "external_id");

-- CreateIndex
CREATE INDEX "import_jobs_salon_id_status_idx" ON "import_jobs"("salon_id", "status");

-- CreateIndex
CREATE INDEX "import_jobs_status_created_at_idx" ON "import_jobs"("status", "created_at");

-- CreateIndex
CREATE INDEX "custom_integration_requests_status_idx" ON "custom_integration_requests"("status");

-- AddForeignKey
ALTER TABLE "booking_connections" ADD CONSTRAINT "booking_connections_salon_id_fkey" FOREIGN KEY ("salon_id") REFERENCES "salons"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_salon_id_fkey" FOREIGN KEY ("salon_id") REFERENCES "salons"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_service_id_fkey" FOREIGN KEY ("service_id") REFERENCES "salon_services"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customers" ADD CONSTRAINT "customers_salon_id_fkey" FOREIGN KEY ("salon_id") REFERENCES "salons"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "import_jobs" ADD CONSTRAINT "import_jobs_salon_id_fkey" FOREIGN KEY ("salon_id") REFERENCES "salons"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "custom_integration_requests" ADD CONSTRAINT "custom_integration_requests_salon_id_fkey" FOREIGN KEY ("salon_id") REFERENCES "salons"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ────────────────────────────────────────────────────────────────────
-- Data migration: port existing calendly_connections into booking_connections
-- ────────────────────────────────────────────────────────────────────
--
-- The old calendly_connections table stays in place for this release cycle
-- (the feature 04 Calendly module is still wired up and will be deprecated
-- in a later pass). Each existing row is duplicated as a BookingConnection
-- row with provider='CALENDLY' so the new BookingService can operate on
-- pre-existing Calendly salons without a re-OAuth.
--
-- For each Calendly-connected salon, we also set salons.active_booking_provider
-- to 'CALENDLY' so those salons keep their current behaviour (new salons
-- default to 'BUILT_IN' via the column default).

INSERT INTO "booking_connections" (
    "id",
    "salon_id",
    "provider",
    "status",
    "external_account_id",
    "external_display_name",
    "encrypted_access_token",
    "encrypted_refresh_token",
    "token_expires_at",
    "config",
    "created_at",
    "updated_at"
)
SELECT
    gen_random_uuid()::text,
    cc."salon_id",
    'CALENDLY'::"booking_provider",
    'ACTIVE'::"booking_connection_status",
    cc."calendly_user_id",
    NULL,
    cc."encrypted_access_token",
    cc."encrypted_refresh_token",
    cc."token_expires_at",
    jsonb_build_object('calendlyOrganizationId', cc."calendly_organization_id"),
    cc."connected_at",
    cc."updated_at"
FROM "calendly_connections" cc
ON CONFLICT ("salon_id") DO NOTHING;

UPDATE "salons" s
SET "active_booking_provider" = 'CALENDLY'::"booking_provider"
WHERE EXISTS (
    SELECT 1 FROM "calendly_connections" cc WHERE cc."salon_id" = s."id"
);
