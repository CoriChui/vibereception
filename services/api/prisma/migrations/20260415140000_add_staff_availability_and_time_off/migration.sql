-- ── StaffAvailability table ─────────────────────────────────────────
-- Weekly working hours per staff member. A row per day-of-week that should
-- NARROW the salon-level hours (or mark the staff member closed that day).
-- Absence of a row means "use salon hours as-is" for that day.
CREATE TABLE "staff_availability" (
  "id"              TEXT PRIMARY KEY,
  "staff_member_id" TEXT NOT NULL,
  "day_of_week"     INTEGER NOT NULL,
  "open"            BOOLEAN NOT NULL DEFAULT TRUE,
  "start_time"      TEXT NOT NULL,
  "end_time"        TEXT NOT NULL,
  "created_at"      TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"      TIMESTAMPTZ NOT NULL,

  CONSTRAINT "staff_availability_staff_member_id_fkey"
    FOREIGN KEY ("staff_member_id") REFERENCES "staff_members"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "staff_availability_staff_member_id_day_of_week_key"
  ON "staff_availability" ("staff_member_id", "day_of_week");

-- ── StaffTimeOff table ──────────────────────────────────────────────
-- Ad-hoc windows (vacation, sick day, etc.). [startAt, endAt) half-open
-- interval, stored UTC. Overlap with a candidate slot → slot excluded.
CREATE TABLE "staff_time_off" (
  "id"              TEXT PRIMARY KEY,
  "staff_member_id" TEXT NOT NULL,
  "start_at"        TIMESTAMPTZ NOT NULL,
  "end_at"          TIMESTAMPTZ NOT NULL,
  "reason"          TEXT,
  "created_at"      TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "staff_time_off_staff_member_id_fkey"
    FOREIGN KEY ("staff_member_id") REFERENCES "staff_members"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "staff_time_off_staff_member_id_start_at_end_at_idx"
  ON "staff_time_off" ("staff_member_id", "start_at", "end_at");
