-- Sandbox isolation in the per-staff double-booking guard.
--
-- Without is_sandbox in the index key, a Playground (sandbox=true) booking
-- collides with a real (sandbox=false) booking on the same (salon, time,
-- service, staff) tuple. The BookingService service-layer conflict check
-- partitions on is_sandbox, but the DB guard didn't — so a sandbox attempt
-- made it past the service check, called the provider adapter (which
-- successfully POSTed to the external calendar), and THEN failed at
-- prisma.booking.create with P2002. The adapter swallowed the error,
-- returned an empty bookingId, and the AI confidently told the customer
-- the slot was confirmed. Meanwhile a phantom Google Calendar event
-- lingered.
--
-- Adding is_sandbox to the index partitions the guard the same way the
-- service-layer check does: real+real collisions are still rejected,
-- sandbox+real and sandbox+sandbox live in their own namespace.

DROP INDEX IF EXISTS "double_booking_guard";

CREATE UNIQUE INDEX "double_booking_guard"
  ON "bookings" ("salon_id", "start_time", "service_name", "staff_member_id", "is_sandbox")
  WHERE "status" IN ('PENDING', 'CONFIRMED') AND "deleted_at" IS NULL;
