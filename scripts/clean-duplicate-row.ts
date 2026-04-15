#!/usr/bin/env tsx
/**
 * One-shot cleanup: remove a single phantom booking row + its orphan
 * Google Calendar event that were created by the double-booking-guard
 * sandbox-isolation bug (see migration
 * 20260415174424_double_booking_guard_sandbox_isolation).
 *
 * Repro:
 *   1. AI writes real booking (staff=Petya, 2026-04-22 18:00, Haircut).
 *   2. Playground DM attempts same slot with isSandbox=true.
 *   3. BookingService service-layer check passes (partitioned on
 *      is_sandbox) → adapter called.
 *   4. Google Calendar POST succeeds → event created.
 *   5. prisma.booking.create fails P2002 (old index didn't include
 *      is_sandbox) → catch path returns empty bookingId.
 *   6. Google push webhook arrives later → PROVIDER_SYNC row gets
 *      inserted with is_sandbox=false, no staff metadata.
 *
 * This script finds that single PROVIDER_SYNC row, deletes the
 * associated Google Calendar event, then hard-deletes the row.
 *
 *   TEST_USER_ID=<uuid> pnpm tsx scripts/clean-duplicate-row.ts
 */

import { PrismaClient } from '@prisma/client';
import { createDecipheriv, createHash } from 'node:crypto';
import * as fs from 'fs';
import * as path from 'path';

// ── Load .env ─────────────────────────────────────────────────────────
const envPath = path.resolve(__dirname, '..', '.env');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
    if (m && !process.env[m[1]]) {
      process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
}

const TEST_USER_ID = process.env.TEST_USER_ID;
const ENCRYPTION_KEY = process.env.ENCRYPTION_KEY;
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CALENDAR_CLIENT_ID;
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CALENDAR_CLIENT_SECRET;

if (!TEST_USER_ID) {
  console.error('TEST_USER_ID env var required');
  process.exit(1);
}
if (!ENCRYPTION_KEY) {
  console.error('ENCRYPTION_KEY env var required');
  process.exit(1);
}

// Target: the specific orphan row from the repro (see header).
const TARGET_START_TIME = new Date('2026-04-22T18:00:00Z');
const TARGET_CREATED_VIA = 'PROVIDER_SYNC' as const;

function decrypt(encryptedText: string, key: string): string {
  const [ivHex, tagHex, ciphertext] = encryptedText.split(':');
  const keyBuffer = createHash('sha256').update(key).digest();
  const iv = Buffer.from(ivHex, 'hex');
  const tag = Buffer.from(tagHex, 'hex');
  const decipher = createDecipheriv('aes-256-gcm', keyBuffer, iv);
  decipher.setAuthTag(tag);
  let out = decipher.update(ciphertext, 'hex', 'utf8');
  out += decipher.final('utf8');
  return out;
}

async function refreshAccessToken(refreshToken: string): Promise<string> {
  if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET) {
    throw new Error('GOOGLE_CALENDAR_CLIENT_ID/SECRET env vars required');
  }
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: GOOGLE_CLIENT_ID,
      client_secret: GOOGLE_CLIENT_SECRET,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }).toString(),
  });
  if (!r.ok) throw new Error(`token refresh failed: ${r.status} ${await r.text()}`);
  const data = (await r.json()) as { access_token: string };
  return data.access_token;
}

async function main() {
  const prisma = new PrismaClient();

  const salon = await prisma.salon.findUnique({ where: { userId: TEST_USER_ID! } });
  if (!salon) throw new Error(`No salon for user ${TEST_USER_ID}`);
  console.log(`Salon ${salon.id}`);

  // Find the specific orphan row — PROVIDER_SYNC at the target slot with
  // no staff metadata (the fingerprint of the webhook-created phantom).
  const orphan = await prisma.booking.findFirst({
    where: {
      salonId: salon.id,
      startTime: TARGET_START_TIME,
      createdVia: TARGET_CREATED_VIA,
      staffMemberId: null,
      provider: 'GOOGLE_CALENDAR',
    },
  });

  if (!orphan) {
    console.log('No matching orphan row found — maybe already cleaned.');
    await prisma.$disconnect();
    return;
  }

  console.log(
    `Found orphan ${orphan.id} (externalBookingId=${orphan.externalBookingId ?? '<none>'})`,
  );

  // Delete from Google Calendar first — if that fails we'd rather
  // leave the DB row so we can retry.
  if (orphan.externalBookingId) {
    const conn = await prisma.bookingConnection.findFirst({
      where: { salonId: salon.id, provider: 'GOOGLE_CALENDAR', status: 'ACTIVE' },
    });
    if (!conn) {
      console.warn('No active Google Calendar connection — skipping external delete');
    } else {
      let accessToken = decrypt(conn.encryptedAccessToken, ENCRYPTION_KEY!);
      const refreshToken = conn.encryptedRefreshToken
        ? decrypt(conn.encryptedRefreshToken, ENCRYPTION_KEY!)
        : null;

      if (!conn.tokenExpiresAt || conn.tokenExpiresAt.getTime() - Date.now() < 120_000) {
        if (!refreshToken) throw new Error('Token expiring and no refresh token available');
        console.log('Refreshing access token...');
        accessToken = await refreshAccessToken(refreshToken);
      }

      const calendarId = (
        (conn.config as { calendarId?: string } | null)?.calendarId ?? 'primary'
      ).toString();
      const encCal = encodeURIComponent(calendarId);
      const encEvent = encodeURIComponent(orphan.externalBookingId);

      let r = await fetch(
        `https://www.googleapis.com/calendar/v3/calendars/${encCal}/events/${encEvent}`,
        { method: 'DELETE', headers: { Authorization: `Bearer ${accessToken}` } },
      );
      if (r.status === 401 && refreshToken) {
        accessToken = await refreshAccessToken(refreshToken);
        r = await fetch(
          `https://www.googleapis.com/calendar/v3/calendars/${encCal}/events/${encEvent}`,
          { method: 'DELETE', headers: { Authorization: `Bearer ${accessToken}` } },
        );
      }
      if (r.ok || r.status === 204) {
        console.log(`Google event ${orphan.externalBookingId} deleted`);
      } else if (r.status === 404 || r.status === 410) {
        console.log(`Google event ${orphan.externalBookingId} already gone`);
      } else {
        throw new Error(`Google delete failed: ${r.status} ${await r.text()}`);
      }
    }
  }

  // Hard-delete the local row.
  await prisma.booking.delete({ where: { id: orphan.id } });
  console.log(`Local row ${orphan.id} hard-deleted`);

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
