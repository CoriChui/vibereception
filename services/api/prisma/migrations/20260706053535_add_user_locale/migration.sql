-- Add UI language preference to users (en | ru | uz). Additive, safe default.
ALTER TABLE "users" ADD COLUMN "locale" TEXT NOT NULL DEFAULT 'en';
