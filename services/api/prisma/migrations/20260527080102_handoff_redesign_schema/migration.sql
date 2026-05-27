-- DropIndex
DROP INDEX "messages_conversation_id_idx";

-- AlterTable
ALTER TABLE "conversations" ADD COLUMN     "human_takeover_at" TIMESTAMPTZ;

-- AlterTable
ALTER TABLE "messages" ADD COLUMN     "needs_review" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "review_reason" TEXT,
ADD COLUMN     "review_resolved_at" TIMESTAMPTZ,
ADD COLUMN     "review_resolved_by_id" TEXT;

-- AlterTable
ALTER TABLE "salons" ADD COLUMN     "ai_reengage_minutes" INTEGER NOT NULL DEFAULT 60;

-- CreateIndex
CREATE INDEX "messages_conversation_id_created_at_idx" ON "messages"("conversation_id", "created_at");

-- CreateIndex
CREATE INDEX "messages_open_flags_idx" ON "messages"("needs_review", "review_resolved_at");

-- AddForeignKey
ALTER TABLE "messages" ADD CONSTRAINT "messages_review_resolved_by_id_fkey" FOREIGN KEY ("review_resolved_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
