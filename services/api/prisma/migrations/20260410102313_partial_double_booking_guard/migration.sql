-- Drop the old unconditional unique constraint
DROP INDEX IF EXISTS "double_booking_guard";
DROP INDEX IF EXISTS "bookings_salon_id_start_time_service_name_key";

-- Create a partial unique index that only applies to active bookings.
-- Cancelled/completed/no-show bookings don't block re-booking the same slot.
CREATE UNIQUE INDEX "double_booking_guard"
  ON "bookings" ("salon_id", "start_time", "service_name")
  WHERE "status" IN ('PENDING', 'CONFIRMED') AND "deleted_at" IS NULL;
