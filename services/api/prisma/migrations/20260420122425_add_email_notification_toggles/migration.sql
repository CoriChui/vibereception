-- AlterTable
ALTER TABLE "salons" ADD COLUMN     "email_on_booking" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "email_on_handoff" BOOLEAN NOT NULL DEFAULT true;
