import type { DatabaseSync } from 'node:sqlite';
import type { NextFunction, Request, Response } from 'express';

const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_IMAGE_BYTES = 6 * 1024 * 1024; // 6 MB

export function createRateLimiter(options: {
  windowMs: number;
  maxRequests: number;
  message: string;
  db?: DatabaseSync;
  bucketPrefix?: string;
}) {
  // In-memory sliding window. The server is a single process and no code or test depends on the
  // rate_limit_hits table contents, so the per-request SQLite DELETE/COUNT/INSERT was dropped.
  // `options.db` is accepted for API compatibility but no longer used.
  const hits = new Map<string, number[]>();
  const SWEEP_INTERVAL_MS = 60_000;
  let lastSweepAt = 0;

  return (req: Request, res: Response, next: NextFunction): void => {
    // Bucket per matched route pattern (":id" stays literal) so varying ids cannot mint new buckets.
    const routePath = typeof req.route?.path === 'string' ? req.route.path : req.path;
    const key = `${options.bucketPrefix ?? 'rl'}:${req.ip || 'unknown'}:${routePath}`;
    const now = Date.now();
    const windowStart = now - options.windowMs;

    if (now - lastSweepAt >= SWEEP_INTERVAL_MS) {
      lastSweepAt = now;
      for (const [k, timestamps] of hits.entries()) {
        if (timestamps.length === 0 || timestamps[timestamps.length - 1] <= windowStart) {
          hits.delete(k);
        }
      }
    }

    const recent = (hits.get(key) ?? []).filter((ts) => ts > windowStart);

    if (recent.length >= options.maxRequests) {
      hits.set(key, recent);
      res.status(429).json({ error: options.message });
      return;
    }

    recent.push(now);
    hits.set(key, recent);

    next();
  };
}

export function validateBase64Image(
  imageBase64: unknown,
  mimeType: unknown
): { cleanBase64: string; mimeType: string; byteSize: number } {
  const mime = typeof mimeType === 'string' && mimeType.trim() ? mimeType.trim().toLowerCase() : 'image/jpeg';
  if (!ALLOWED_IMAGE_MIMES.has(mime)) {
    throw new Error('فرمت تصویر مجاز نیست. فقط JPG، PNG یا WebP پذیرفته می‌شود.');
  }

  if (typeof imageBase64 !== 'string' || !imageBase64.trim()) {
    throw new Error('تصویر ارسال نشده است.');
  }

  const stripped = imageBase64.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '').trim();
  if (!/^[A-Za-z0-9+/=]+$/.test(stripped)) {
    throw new Error('ساختار داده تصویر نامعتبر است.');
  }

  const approxBytes = Math.floor((stripped.length * 3) / 4);
  if (approxBytes <= 0 || approxBytes > MAX_IMAGE_BYTES) {
    throw new Error('حجم تصویر باید کمتر از ۶ مگابایت باشد.');
  }

  return { cleanBase64: stripped, mimeType: mime, byteSize: approxBytes };
}

const ALLOWED_AUDIO_MIMES = new Set([
  'audio/webm',
  'audio/mp4',
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/ogg',
  'audio/aac',
]);
const MAX_AUDIO_BYTES = 6 * 1024 * 1024; // 6 MB

export function validateBase64Audio(
  audioBase64: unknown,
  mimeType: unknown
): { cleanBase64: string; mimeType: string; byteSize: number } {
  const rawMime = typeof mimeType === 'string' && mimeType.trim() ? mimeType.trim().toLowerCase() : 'audio/webm';
  const baseMime = rawMime.split(';')[0]?.trim() || 'audio/webm';
  if (!ALLOWED_AUDIO_MIMES.has(baseMime)) {
    throw new Error('فرمت فایل صوتی پشتیبانی نمی‌شود. فقط WebM، MP4، MP3، WAV یا OGG مجاز است.');
  }

  if (typeof audioBase64 !== 'string' || !audioBase64.trim()) {
    throw new Error('فایل صوتی ارسال نشده است.');
  }

  const stripped = audioBase64.replace(/^data:audio\/[a-zA-Z0-9.+;= -]+;base64,/, '').trim();
  if (!/^[A-Za-z0-9+/=]+$/.test(stripped)) {
    throw new Error('ساختار داده صوتی نامعتبر است.');
  }

  const approxBytes = Math.floor((stripped.length * 3) / 4);
  if (approxBytes <= 0 || approxBytes > MAX_AUDIO_BYTES) {
    throw new Error('حجم فایل صوتی باید کمتر از ۶ مگابایت باشد.');
  }

  return { cleanBase64: stripped, mimeType: baseMime, byteSize: approxBytes };
}

export class VersionConflictError extends Error {
  readonly serverVersion: number;
  readonly serverRecord: unknown;

  constructor(message: string, serverVersion: number, serverRecord: unknown) {
    super(message);
    this.name = 'VersionConflictError';
    this.serverVersion = serverVersion;
    this.serverRecord = serverRecord;
  }
}

export function assertExpectedVersion(
  expectedVersion: unknown,
  currentVersion: number,
  serverRecord: unknown
): void {
  if (expectedVersion === undefined || expectedVersion === null) return;
  const parsed = Number(expectedVersion);
  if (Number.isSafeInteger(parsed) && parsed !== currentVersion) {
    throw new VersionConflictError(
      'تضاد نسخه (Sync Conflict): این رکورد در سرور به‌روزرسانی شده است.',
      currentVersion,
      serverRecord
    );
  }
}

export function isProductionRuntime(): boolean {
  return process.env.NODE_ENV === 'production';
}
