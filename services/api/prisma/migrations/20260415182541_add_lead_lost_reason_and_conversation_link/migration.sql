-- CreateEnum
CREATE TYPE "lead_lost_reason" AS ENUM ('price', 'timing', 'no_response', 'competitor', 'other');

-- AlterTable
ALTER TABLE "leads" ADD COLUMN     "conversation_id" TEXT,
ADD COLUMN     "lost_reason" "lead_lost_reason",
ADD COLUMN     "notes" TEXT;

-- CreateIndex
CREATE INDEX "leads_conversation_id_idx" ON "leads"("conversation_id");

-- AddForeignKey
ALTER TABLE "leads" ADD CONSTRAINT "leads_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Backfill conversation_id by matching (salon_id, external_user_id, channel)
-- to the most recent conversation with that tuple. We use DISTINCT ON to
-- pick the latest conversation per tuple, then update every lead row.
UPDATE "leads" l
SET    "conversation_id" = c.id
FROM   (
  SELECT DISTINCT ON (salon_id, external_user_id, channel)
         id, salon_id, external_user_id, channel
  FROM   "conversations"
  ORDER BY salon_id, external_user_id, channel, created_at DESC
) c
WHERE  l.salon_id = c.salon_id
   AND l.external_user_id = c.external_user_id
   AND l.channel = c.channel;
