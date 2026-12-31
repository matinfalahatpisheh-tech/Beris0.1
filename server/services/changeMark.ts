import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

/**
 * One mark for each business, which moves every time something in that business is recorded.
 *
 * A screen that is open asks for the mark every few seconds and loads the data again only when the
 * mark has moved. So what a colleague records shows up without anyone pressing refresh, and a quiet
 * business costs one small request, never a whole snapshot.
 *
 * The mark is kept in memory: the server is one process on one database. A restart begins a new
 * series, which makes every open screen load once more; that is the safe side to err on.
 */
const series = crypto.randomBytes(6).toString('hex');
const counts = new Map<string, number>();

export function changeMarkOf(businessId: string): string {
  return `${series}.${counts.get(businessId) ?? 0}`;
}

export function markBusinessChanged(businessId: string): void {
  counts.set(businessId, (counts.get(businessId) ?? 0) + 1);
}

const READS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Moves the mark of the signed-in person's business after any request that changed something and
 * was accepted. It sits in front of every route, so a route added later is covered without being
 * told; a refused request (4xx, 5xx) and a request from nobody move nothing.
 */
export function markChangesOnSuccess(req: Request, res: Response, next: NextFunction): void {
  if (!READS.has(req.method) && req.path.startsWith('/api/')) {
    res.on('finish', () => {
      const businessId = (req as Request & { session?: { businessId?: string } }).session?.businessId;
      if (businessId && res.statusCode < 400) markBusinessChanged(businessId);
    });
  }
  next();
}
