-- AlterTable
ALTER TABLE "users" ADD COLUMN     "onboarding_completed_at" TIMESTAMPTZ,
ADD COLUMN     "onboarding_completed_steps" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
ADD COLUMN     "onboarding_current_step" INTEGER NOT NULL DEFAULT 0;
