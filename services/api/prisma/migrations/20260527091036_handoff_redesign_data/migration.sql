-- Backfill: convert existing HANDOFF conversations to the new assignedTo=HUMAN model.
-- Recent HANDOFFs (within 7 days) become ACTIVE with assignedTo=HUMAN; the takeover
-- stamp is best-effort populated from updated_at so the auto-reengage cron has a
-- reference point.
-- Stale HANDOFFs (>7 days inactive) are closed.

UPDATE conversations
SET
  assigned_to = 'HUMAN',
  human_takeover_at = updated_at,
  status = 'ACTIVE'
WHERE status = 'HANDOFF' AND updated_at > NOW() - INTERVAL '7 days';

UPDATE conversations
SET status = 'CLOSED'
WHERE status = 'HANDOFF' AND updated_at <= NOW() - INTERVAL '7 days';
