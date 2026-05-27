/*
  Warnings:

  - The values [HANDOFF] on the enum `conversation_status` will be removed. If these variants are still used in the database, this will fail.

*/
-- AlterEnum
BEGIN;
CREATE TYPE "conversation_status_new" AS ENUM ('ACTIVE', 'CLOSED');
ALTER TABLE "public"."conversations" ALTER COLUMN "status" DROP DEFAULT;
ALTER TABLE "conversations" ALTER COLUMN "status" TYPE "conversation_status_new" USING ("status"::text::"conversation_status_new");
ALTER TYPE "conversation_status" RENAME TO "conversation_status_old";
ALTER TYPE "conversation_status_new" RENAME TO "conversation_status";
DROP TYPE "public"."conversation_status_old";
ALTER TABLE "conversations" ALTER COLUMN "status" SET DEFAULT 'ACTIVE';
COMMIT;
