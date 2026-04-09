-- The previous migration (20260408235000_add_salon_service_provider_link)
-- created a PARTIAL unique index with `WHERE provider IS NOT NULL AND
-- external_service_id IS NOT NULL`. That looked safer on paper — it excludes
-- manually-created rows (provider/external_service_id both null) from the
-- constraint — but it breaks Prisma's upsert() because Prisma emits standard
-- `INSERT ... ON CONFLICT (cols) DO UPDATE`, and PostgreSQL's ON CONFLICT
-- cannot target partial indexes via constraint inference. The previous run
-- failed at runtime with error 42P10 "there is no unique or exclusion
-- constraint matching the ON CONFLICT specification".
--
-- Fix: replace the partial index with a plain unique index over the same
-- columns. Manually-created services (both NULL) are still safe because
-- PostgreSQL's default `NULLS DISTINCT` treats each NULL as unique, so many
-- rows can coexist with (salon_id='x', provider=NULL, external_service_id=
-- NULL) without collision. The idempotency semantics for imported rows are
-- preserved identically for (salon_id, CALENDLY, '<uri>') tuples.

DROP INDEX IF EXISTS "salon_services_external_service_idempotency";

CREATE UNIQUE INDEX "salon_services_external_service_idempotency"
  ON "salon_services" ("salon_id", "provider", "external_service_id");
