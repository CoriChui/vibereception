#!/usr/bin/env npx tsx
/**
 * Automated screencast recorder for Meta App Review.
 *
 * Uses Playwright to walk through the app flow, records video,
 * then burns in SRT captions via ffmpeg.
 *
 * Usage: npx tsx scripts/record-screencast.ts
 * Output: docs/screencast.mp4 (with captions burned in)
 */

import { chromium } from 'playwright';
import { execSync } from 'child_process';
import * as path from 'path';
import * as fs from 'fs';

const BASE_URL = process.env.APP_URL ?? 'https://app.vibereception.com';
const EMAIL = 'reviewer+meta@vibereception.com';
const PASSWORD = process.env.META_REVIEW_PASSWORD ?? '';
const OUTPUT_DIR = path.resolve(__dirname, '..', 'docs');
const RAW_VIDEO = path.join(OUTPUT_DIR, 'screencast-raw.webm');
const FINAL_VIDEO = path.join(OUTPUT_DIR, 'screencast.mp4');
const SRT_FILE = path.join(OUTPUT_DIR, 'screencast-captions.srt');

async function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

async function main() {
  if (!PASSWORD) throw new Error('Set META_REVIEW_PASSWORD to the reviewer account password');
  console.log('Launching browser...');
  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    recordVideo: {
      dir: OUTPUT_DIR,
      size: { width: 1440, height: 900 },
    },
  });

  const page = await context.newPage();

  try {
    // ── Scene 1: Authenticate via API (no login form in UI) ──
    console.log('1/8 Authenticating via API...');
    const API_URL = BASE_URL.replace('app.', 'api.') + '/api';
    const loginResp = await page.request.post(`${API_URL}/auth/login`, {
      data: { email: EMAIL, password: PASSWORD },
    });
    if (!loginResp.ok()) {
      // Fall back to local API
      const localResp = await page.request.post('http://localhost:4730/api/auth/login', {
        data: { email: EMAIL, password: PASSWORD },
      });
      const localData = await localResp.json();
      const token = localData.data?.token ?? localData.token;
      if (token) {
        await page.goto(`${BASE_URL}/dashboard`);
        await page.evaluate((t: string) => localStorage.setItem('token', t), token);
        await page.reload();
      }
    } else {
      const data = await loginResp.json();
      const token = data.data?.token ?? data.token;
      if (token) {
        await page.goto(`${BASE_URL}/dashboard`);
        await page.evaluate((t: string) => localStorage.setItem('token', t), token);
        await page.reload();
      }
    }
    await page.waitForURL('**/dashboard**', { timeout: 15000 }).catch(() => {});
    await page.goto(`${BASE_URL}/dashboard`);
    await sleep(3000);

    // ── Scene 3: Dashboard tour ──
    console.log('3/8 Dashboard tour');
    // Click Conversations
    const convLink = page.locator('a[href*="conversations"], nav >> text=Conversations').first();
    if (await convLink.isVisible()) {
      await convLink.click();
      await sleep(2500);
    }

    // Click Bookings
    const bookingsLink = page.locator('a[href*="bookings"], nav >> text=Bookings').first();
    if (await bookingsLink.isVisible()) {
      await bookingsLink.click();
      await sleep(2500);
    }

    // Click Staff
    const staffLink = page.locator('a[href*="staff"], nav >> text=Staff').first();
    if (await staffLink.isVisible()) {
      await staffLink.click();
      await sleep(2500);
    }

    // ── Scene 4: Navigate to Playground ──
    console.log('4/8 Opening Playground');
    const playgroundLink = page.locator('a[href*="playground"], nav >> text=Playground').first();
    if (await playgroundLink.isVisible()) {
      await playgroundLink.click();
    } else {
      await page.goto(`${BASE_URL}/dashboard/playground`);
    }
    await sleep(3000);

    // Reset playground first
    const resetBtn = page.locator('button:has-text("Reset"), button:has-text("Clear")').first();
    if (await resetBtn.isVisible()) {
      await resetBtn.click();
      await sleep(2000);
    }

    // ── Scene 5: Click suggested prompt ──
    console.log('5/8 Sending suggested prompt');
    const suggestedPrompt = page.locator('button:has-text("availability for a haircut")').first();
    if (await suggestedPrompt.isVisible()) {
      await suggestedPrompt.click();
    } else {
      // Fall back to typing manually
      const textarea = page.locator('textarea').first();
      await textarea.fill('Hi, do you have availability for a haircut tomorrow at 3pm?');
      await sleep(300);
      const sendBtn = page.locator('button:has-text("Send")').first();
      await sendBtn.click();
    }

    // ── Scene 6: Wait for AI response ──
    console.log('6/8 Waiting for AI response...');
    // Wait for "thinking" to appear and then disappear, or for response text
    await sleep(8000); // Give AI time to respond

    // Scroll to see full response
    await page.evaluate(() => {
      const scrollable = document.querySelector('[class*="overflow-y-auto"]');
      if (scrollable) scrollable.scrollTop = scrollable.scrollHeight;
    });
    await sleep(3000);

    // ── Scene 7: Second message — book it ──
    console.log('7/8 Booking confirmation');
    const textarea = page.locator('textarea').first();
    await textarea.fill('Yes please, my name is Jane, email jane@test.com');
    await sleep(500);
    const sendBtn = page.locator('button:has-text("Send")').first();
    await sendBtn.click();
    await sleep(8000);

    // Scroll to bottom
    await page.evaluate(() => {
      const scrollable = document.querySelector('[class*="overflow-y-auto"]');
      if (scrollable) scrollable.scrollTop = scrollable.scrollHeight;
    });
    await sleep(3000);

    // ── Scene 8: Show bookings page ──
    console.log('8/8 Showing bookings');
    const bookingsLink2 = page.locator('a[href*="bookings"], nav >> text=Bookings').first();
    if (await bookingsLink2.isVisible()) {
      await bookingsLink2.click();
      await sleep(4000);
    }

    // Final pause
    await sleep(3000);

    console.log('Recording complete. Closing browser...');
  } catch (err) {
    console.error('Error during recording:', err);
  }

  // Close context to finalize the video
  await context.close();
  await browser.close();

  // Find the recorded video (Playwright saves with a random name)
  const videoFiles = fs
    .readdirSync(OUTPUT_DIR)
    .filter((f) => f.endsWith('.webm') && f !== 'screencast-raw.webm')
    .map((f) => ({
      name: f,
      mtime: fs.statSync(path.join(OUTPUT_DIR, f)).mtimeMs,
    }))
    .sort((a, b) => b.mtime - a.mtime);

  if (videoFiles.length === 0) {
    console.error('No video file found!');
    process.exit(1);
  }

  const recordedVideo = path.join(OUTPUT_DIR, videoFiles[0].name);
  console.log(`Video saved: ${recordedVideo}`);

  // Rename to raw
  fs.renameSync(recordedVideo, RAW_VIDEO);

  // Burn in captions via ffmpeg
  if (fs.existsSync(SRT_FILE)) {
    console.log('Burning in captions with ffmpeg...');
    try {
      // Escape colons and backslashes in the SRT path for ffmpeg's subtitle filter
      const escapedSrt = SRT_FILE.replace(/\\/g, '/').replace(/:/g, '\\:');
      execSync(
        `ffmpeg -y -i "${RAW_VIDEO}" -vf "subtitles=${escapedSrt}:force_style='FontSize=22,PrimaryColour=&Hffffff&,OutlineColour=&H000000&,Outline=2,MarginV=40'" "${FINAL_VIDEO}"`,
        { stdio: 'inherit' },
      );
      console.log(`Final video with captions: ${FINAL_VIDEO}`);
      fs.unlinkSync(RAW_VIDEO);
    } catch (err) {
      console.error('ffmpeg failed, keeping raw video:', err);
      fs.renameSync(RAW_VIDEO, FINAL_VIDEO.replace('.mp4', '-raw.webm'));
    }
  } else {
    console.log('No SRT file found, converting without captions...');
    execSync(`ffmpeg -y -i "${RAW_VIDEO}" "${FINAL_VIDEO}"`, { stdio: 'inherit' });
    fs.unlinkSync(RAW_VIDEO);
  }

  console.log(`Done! Upload ${FINAL_VIDEO} to Meta.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
