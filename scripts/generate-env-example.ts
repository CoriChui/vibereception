/**
 * Generates .env.example files from Zod schemas in @receptionist/shared.
 *
 * Usage: npx tsx scripts/generate-env-example.ts [--check]
 *   --check   Exit with code 1 if any .env.example is out of date (for CI/hooks).
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ZodObject, ZodTypeAny } from 'zod';
import { ApiEnvSchema, WebEnvSchema, RootEnvSchema } from '@receptionist/shared';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CHECK_MODE = process.argv.includes('--check');

// ── Helpers ──────────────────────────────────────────────────────────

interface EnvVarMeta {
  key: string;
  required: boolean;
  defaultValue: string;
}

function extractMeta(schema: ZodObject<Record<string, ZodTypeAny>>): EnvVarMeta[] {
  const shape = schema.shape;
  const result: EnvVarMeta[] = [];

  for (const key of Object.keys(shape)) {
    const field = shape[key];
    let def = field._def;

    let required = true;
    let defaultValue = '';

    // Unwrap wrappers iteratively (order varies depending on chaining)
    let depth = 0;
    while (depth++ < 10) {
      if (def.typeName === 'ZodPipeline') {
        def = def.in._def;
      } else if (def.typeName === 'ZodEffects') {
        def = def.schema._def;
      } else if (def.typeName === 'ZodDefault') {
        defaultValue = String(def.defaultValue());
        def = def.innerType._def;
      } else if (def.typeName === 'ZodOptional') {
        required = false;
        def = def.innerType._def;
      } else {
        break;
      }
    }

    result.push({ key, required, defaultValue });
  }

  return result;
}

// Comment sections for grouping related vars
const API_SECTIONS: Record<string, string[]> = {
  '# Database': ['DATABASE_URL'],
  '# Auth': ['JWT_SECRET', 'JWT_EXPIRY', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'],
  '# Stripe': [
    'STRIPE_SECRET_KEY',
    'STRIPE_WEBHOOK_SECRET',
    'STRIPE_PRO_PRICE_ID',
    'STRIPE_ENTERPRISE_PRICE_ID',
    'STRIPE_TOPUP_5_PRICE_ID',
    'STRIPE_TOPUP_10_PRICE_ID',
    'STRIPE_TOPUP_20_PRICE_ID',
  ],
  '# AI Provider API Keys (platform-managed)': [
    'OPENAI_API_KEY',
    'ANTHROPIC_API_KEY',
    'GOOGLE_AI_API_KEY',
  ],
  '# Encryption': ['ENCRYPTION_KEY'],
  '# Telegram': ['TELEGRAM_WEBHOOK_BASE_URL'],
  '# ZeroClaw Bot': ['ZEROCLAW_BOT_IMAGE', 'ZEROCLAW_DATA_DIR'],
  '# Brave Search (optional)': ['BRAVE_API_KEY'],
  '# Server': ['PORT', 'NODE_ENV', 'FRONTEND_URL', 'LOG_LEVEL'],
};

const WEB_SECTIONS: Record<string, string[]> = {
  '# Frontend': [
    'VITE_API_URL',
    'VITE_GOOGLE_CLIENT_ID',
    'VITE_STRIPE_PRO_PRICE_ID',
    'VITE_STRIPE_ENTERPRISE_PRICE_ID',
    'VITE_CRISP_WEBSITE_ID',
  ],
};

const ROOT_SECTIONS: Record<string, string[]> = {
  '# Database (Docker Compose)': ['POSTGRES_PASSWORD'],
};

function generateEnvExample(meta: EnvVarMeta[], sections: Record<string, string[]>): string {
  const metaMap = new Map(meta.map((m) => [m.key, m]));
  const lines: string[] = [];
  const rendered = new Set<string>();

  for (const [header, keys] of Object.entries(sections)) {
    if (lines.length > 0) lines.push('');
    lines.push(header);

    for (const key of keys) {
      const m = metaMap.get(key);
      if (m) {
        lines.push(`${m.key}=${m.defaultValue}`);
        rendered.add(key);
      }
    }
  }

  // Any vars not in sections get appended at the end
  for (const m of meta) {
    if (!rendered.has(m.key)) {
      lines.push(`${m.key}=${m.defaultValue}`);
    }
  }

  return lines.join('\n') + '\n';
}

// ── Generate ─────────────────────────────────────────────────────────

const files: { path: string; content: string }[] = [
  {
    path: path.join(ROOT, 'services/api/.env.example'),
    content: generateEnvExample(extractMeta(ApiEnvSchema), API_SECTIONS),
  },
  {
    path: path.join(ROOT, 'apps/web/.env.example'),
    content: generateEnvExample(extractMeta(WebEnvSchema), WEB_SECTIONS),
  },
  {
    path: path.join(ROOT, '.env.example'),
    content: generateEnvExample(
      [...extractMeta(RootEnvSchema), ...extractMeta(ApiEnvSchema), ...extractMeta(WebEnvSchema)],
      { ...ROOT_SECTIONS, ...API_SECTIONS, ...WEB_SECTIONS },
    ),
  },
];

let outOfDate = false;

for (const file of files) {
  const relative = path.relative(ROOT, file.path);

  if (CHECK_MODE) {
    const existing = fs.existsSync(file.path) ? fs.readFileSync(file.path, 'utf-8') : '';
    if (existing !== file.content) {
      console.error(`❌ ${relative} is out of date. Run: pnpm generate:env`);
      outOfDate = true;
    } else {
      console.log(`✅ ${relative} is up to date`);
    }
  } else {
    fs.writeFileSync(file.path, file.content, 'utf-8');
    console.log(`✅ Generated ${relative}`);
  }
}

if (CHECK_MODE && outOfDate) {
  process.exit(1);
}
