#!/usr/bin/env tsx
/**
 * One-shot cleanup: delete every Google Calendar event on the active
 * connection AND hard-delete every local Booking row for the test user's
 * salon. Used to get to a clean slate before re-running the e2e harness.
 *
 *   TEST_USER_ID=<uuid> pnpm tsx scripts/nuke-bookings.ts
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

  const conn = await prisma.bookingConnection.findFirst({
    where: { salonId: salon.id, provider: 'GOOGLE_CALENDAR', status: 'ACTIVE' },
  });
  if (!conn) throw new Error('No active Google Calendar connection');

  let accessToken = decrypt(conn.encryptedAccessToken, ENCRYPTION_KEY!);
  const refreshToken = conn.encryptedRefreshToken
    ? decrypt(conn.encryptedRefreshToken, ENCRYPTION_KEY!)
    : null;

  // If expiring in less than 2 min, refresh
  if (!conn.tokenExpiresAt || conn.tokenExpiresAt.getTime() - Date.now() < 120_000) {
    if (!refreshToken) throw new Error('Token expiring and no refresh token available');
    console.log('Refreshing access token...');
    accessToken = await refreshAccessToken(refreshToken);
  }

  // Figure out calendar id (defaults to primary)
  const calendarId = (
    (conn.config as { calendarId?: string } | null)?.calendarId ?? 'primary'
  ).toString();
  const encCal = encodeURIComponent(calendarId);

  // Delete each Google event we have locally by externalBookingId.
  const rows = await prisma.booking.findMany({
    where: {
      salonId: salon.id,
      provider: 'GOOGLE_CALENDAR',
      externalBookingId: { not: null },
    },
    select: { id: true, externalBookingId: true, serviceName: true, startTime: true },
  });
  console.log(`${rows.length} Google-backed bookings to delete`);

  let deleted = 0;
  let notFound = 0;
  let errored = 0;
  for (const row of rows) {
    const eventId = row.externalBookingId!;
    let r = await fetch(
      `https://www.googleapis.com/calendar/v3/calendars/${encCal}/events/${encodeURIComponent(eventId)}`,
      { method: 'DELETE', headers: { Authorization: `Bearer ${accessToken}` } },
    );
    if (r.status === 401 && refreshToken) {
      // refresh once and retry
      accessToken = await refreshAccessToken(refreshToken);
      r = await fetch(
        `https://www.googleapis.com/calendar/v3/calendars/${encCal}/events/${encodeURIComponent(eventId)}`,
        { method: 'DELETE', headers: { Authorization: `Bearer ${accessToken}` } },
      );
    }
    if (r.ok || r.status === 204) deleted++;
    else if (r.status === 410 || r.status === 404) notFound++;
    else {
      errored++;
      console.log(
        `  failed ${row.serviceName} ${row.startTime.toISOString()}: ${r.status} ${await r.text()}`,
      );
    }
  }
  console.log(`Google: ${deleted} deleted, ${notFound} already gone, ${errored} errors`);

  // Also proactively wipe any events in the calendar we may not know about
  // (legacy sync artifacts). List upcoming events and delete by id.
  const sweepFrom = new Date(Date.now() - 180 * 86_400_000).toISOString();
  const sweepTo = new Date(Date.now() + 365 * 86_400_000).toISOString();
  let pageToken: string | undefined;
  let sweepDeleted = 0;
  do {
    const url = new URL(`https://www.googleapis.com/calendar/v3/calendars/${encCal}/events`);
    url.searchParams.set('timeMin', sweepFrom);
    url.searchParams.set('timeMax', sweepTo);
    url.searchParams.set('singleEvents', 'true');
    url.searchParams.set('maxResults', '250');
    if (pageToken) url.searchParams.set('pageToken', pageToken);
    const r = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!r.ok) {
      console.log(`  sweep list failed: ${r.status} ${await r.text()}`);
      break;
    }
    const data = (await r.json()) as {
      items?: Array<{ id?: string; status?: string }>;
      nextPageToken?: string;
    };
    for (const item of data.items ?? []) {
      if (!item.id || item.status === 'cancelled') continue;
      const dr = await fetch(
        `https://www.googleapis.com/calendar/v3/calendars/${encCal}/events/${encodeURIComponent(item.id)}`,
        { method: 'DELETE', headers: { Authorization: `Bearer ${accessToken}` } },
      );
      if (dr.ok || dr.status === 204) sweepDeleted++;
    }
    pageToken = data.nextPageToken;
  } while (pageToken);
  console.log(`Google sweep: ${sweepDeleted} additional events deleted`);

  // Wipe all local booking rows for this salon
  const dbDel = await prisma.booking.deleteMany({ where: { salonId: salon.id } });
  console.log(`DB: ${dbDel.count} booking rows hard-deleted`);

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
