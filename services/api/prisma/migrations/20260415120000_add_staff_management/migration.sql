-- ── Staff assignment policy enum ────────────────────────────────────
CREATE TYPE "staff_assignment_policy" AS ENUM ('ASK_CUSTOMER', 'LEAVE_UNASSIGNED', 'AUTO_LEAST_BOOKED');

-- ── Salon.staffAssignmentPolicy ─────────────────────────────────────
ALTER TABLE "salons"
  ADD COLUMN "staff_assignment_policy" "staff_assignment_policy" NOT NULL DEFAULT 'ASK_CUSTOMER';

-- ── StaffMember table ───────────────────────────────────────────────
CREATE TABLE "staff_members" (
  "id"                TEXT PRIMARY KEY,
  "salon_id"          TEXT NOT NULL,
  "name"              TEXT NOT NULL,
  "role"              TEXT,
  "instagram_handle"  TEXT,
  "is_active"         BOOLEAN NOT NULL DEFAULT TRUE,
  "created_at"        TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"        TIMESTAMPTZ NOT NULL,

  CONSTRAINT "staff_members_salon_id_fkey"
    FOREIGN KEY ("salon_id") REFERENCES "salons"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "staff_members_salon_id_idx" ON "staff_members" ("salon_id");

-- Case-insensitive name uniqueness per salon. Prevents "Maria" / "maria" /
-- "Maria " / "  maria  " duplicates at the DB layer. No application-side
-- normalization column needed.
CREATE UNIQUE INDEX "staff_members_salon_id_name_ci_key"
  ON "staff_members" ("salon_id", lower(btrim("name")));

-- ── StaffServiceAssignment table ────────────────────────────────────
CREATE TABLE "staff_service_assignments" (
  "id"                TEXT PRIMARY KEY,
  "staff_member_id"   TEXT NOT NULL,
  "salon_service_id"  TEXT NOT NULL,
  "created_at"        TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "staff_service_assignments_staff_member_id_fkey"
    FOREIGN KEY ("staff_member_id") REFERENCES "staff_members"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "staff_service_assignments_salon_service_id_fkey"
    FOREIGN KEY ("salon_service_id") REFERENCES "salon_services"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "staff_service_assignments_staff_member_id_salon_service_id_key"
  ON "staff_service_assignments" ("staff_member_id", "salon_service_id");
CREATE INDEX "staff_service_assignments_salon_service_id_idx"
  ON "staff_service_assignments" ("salon_service_id");

-- ── Booking.staffMemberId + snapshot ────────────────────────────────
ALTER TABLE "bookings"
  ADD COLUMN "staff_member_id"   TEXT,
  ADD COLUMN "staff_member_name" TEXT;

ALTER TABLE "bookings"
  ADD CONSTRAINT "bookings_staff_member_id_fkey"
    FOREIGN KEY ("staff_member_id") REFERENCES "staff_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "bookings_salon_id_staff_member_id_idx"
  ON "bookings" ("salon_id", "staff_member_id");

-- ── Per-staff double-booking guard ──────────────────────────────────
-- Replaces the previous (salon_id, start_time, service_name) partial index
-- with a scope that includes staff_member_id. Two different staff can now
-- hold the same time slot; same-staff double-booking is still rejected.
-- Bookings with no staff assigned fall into the "NULL bucket" — Postgres
-- treats NULL as distinct in UNIQUE indexes, which means unassigned bookings
-- at the same time are NOT auto-rejected by the guard. Per-staff conflict
-- detection in BookingService handles the nuanced rules (same-staff =
-- conflict; no-staff vs no-staff = salon-wide check at service layer).
DROP INDEX IF EXISTS "double_booking_guard";

CREATE UNIQUE INDEX "double_booking_guard"
  ON "bookings" ("salon_id", "start_time", "service_name", "staff_member_id")
  WHERE "status" IN ('PENDING', 'CONFIRMED') AND "deleted_at" IS NULL;
