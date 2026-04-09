-- Drop the legacy calendly_connections table. Its data was mirrored into
-- booking_connections during the F-11 migration window (see the dual-write
-- block that used to live in the legacy CalendlyController.handleCallback),
-- so no data loss: every active Calendly connection is already represented
-- in booking_connections as provider = 'CALENDLY'.
DROP TABLE IF EXISTS "calendly_connections";
