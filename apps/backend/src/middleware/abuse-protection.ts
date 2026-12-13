import type { Request, RequestHandler } from 'express';

export interface AbuseProtectionLimits {
  windowMs: number;
  authRequests: number;
  githubRequests: number;
  reviewRequests: number;
  otherRequests: number;
  maxRateLimitBuckets: number;
  maxConcurrentReviewsPerUser: number;
  maxConcurrentReviewsGlobal: number;
  reviewExecutionTimeoutMs: number;
}

export type RateLimitBucket = 'auth' | 'github' | 'review' | 'other';

interface WindowRecord { count: number; resetAt: number }

/** Process-local protection. The application currently uses process-local review progress too. */
export class AbuseProtection {
  private readonly windows = new Map<string, WindowRecord>();
  private readonly activeReviews = new Map<string, number>();
  private globalActiveReviews = 0;
  private lastPrunedAt = 0;

  constructor(readonly limits: AbuseProtectionLimits, private readonly now: () => number = Date.now) {}

  consume(bucket: RateLimitBucket, identity: string): { allowed: boolean; remaining: number; resetAt: number } {
    const now = this.now();
    if (now - this.lastPrunedAt >= this.limits.windowMs) {
      for (const [key, record] of this.windows) if (record.resetAt <= now) this.windows.delete(key);
      this.lastPrunedAt = now;
    }
    const key = `${bucket}:${identity}`;
    let record = this.windows.get(key);
    if (!record || record.resetAt <= now) {
      if (!record && this.windows.size >= this.limits.maxRateLimitBuckets) {
        return { allowed: false, remaining: 0, resetAt: now + this.limits.windowMs };
      }
      record = { count: 0, resetAt: now + this.limits.windowMs };
      this.windows.set(key, record);
    }
    const limit = this.limitFor(bucket);
    if (record.count >= limit) return { allowed: false, remaining: 0, resetAt: record.resetAt };
    record.count += 1;
    return { allowed: true, remaining: Math.max(0, limit - record.count), resetAt: record.resetAt };
  }

  acquireReview(userId: string): (() => void) | null {
    const userCount = this.activeReviews.get(userId) ?? 0;
    if (userCount >= this.limits.maxConcurrentReviewsPerUser
      || this.globalActiveReviews >= this.limits.maxConcurrentReviewsGlobal) return null;
    this.activeReviews.set(userId, userCount + 1);
    this.globalActiveReviews += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const current = this.activeReviews.get(userId) ?? 0;
      if (current <= 1) this.activeReviews.delete(userId);
      else this.activeReviews.set(userId, current - 1);
      this.globalActiveReviews = Math.max(0, this.globalActiveReviews - 1);
    };
  }

  private limitFor(bucket: RateLimitBucket): number {
    switch (bucket) {
      case 'auth': return this.limits.authRequests;
      case 'github': return this.limits.githubRequests;
      case 'review': return this.limits.reviewRequests;
      case 'other': return this.limits.otherRequests;
    }
  }
}

export function createRateLimitMiddleware(
  protection: AbuseProtection,
  bucket: RateLimitBucket,
  identityMode: 'user' | 'ip' | 'user-or-ip' = bucket === 'auth' ? 'ip' : 'user-or-ip',
): RequestHandler {
  return (request, response, next) => {
    const ip = request.ip || request.socket.remoteAddress || 'unknown';
    const userId = authenticatedUserId(request);
    const identity = identityMode === 'ip' ? `ip:${ip}`
      : identityMode === 'user' ? `user:${userId ?? 'unauthenticated'}`
        : `user:${userId ?? `ip:${ip}`}`;
    const result = protection.consume(bucket, identity);
    const limit = bucket === 'auth' ? protection.limits.authRequests
      : bucket === 'github' ? protection.limits.githubRequests
        : bucket === 'review' ? protection.limits.reviewRequests : protection.limits.otherRequests;
    response.setHeader('RateLimit-Limit', String(limit));
    response.setHeader('RateLimit-Remaining', String(result.remaining));
    response.setHeader('RateLimit-Reset', String(Math.ceil(result.resetAt / 1000)));
    if (!result.allowed) {
      const retryAfter = Math.max(1, Math.ceil((result.resetAt - Date.now()) / 1000));
      response.setHeader('Retry-After', String(retryAfter));
      response.status(429).json({
        success: false,
        error: { code: 'RATE_LIMIT_EXCEEDED', message: 'Too many requests. Please try again later.' },
      });
      return;
    }
    next();
  };
}

export function createReviewConcurrencyMiddleware(protection: AbuseProtection): RequestHandler {
  return (request, response, next) => {
    const userId = authenticatedUserId(request);
    if (!userId) {
      response.status(401).json({ success: false, error: { code: 'AUTHENTICATION_REQUIRED', message: 'Authentication is required' } });
      return;
    }
    const release = protection.acquireReview(userId);
    if (!release) {
      response.setHeader('Retry-After', '10');
      response.status(429).json({
        success: false,
        error: { code: 'REVIEW_CONCURRENCY_LIMIT', message: 'Your review capacity is currently in use. Please try again shortly.' },
      });
      return;
    }
    const controller = new AbortController();
    request.reviewAbortSignal = controller.signal;
    const timeout = setTimeout(() => controller.abort(), protection.limits.reviewExecutionTimeoutMs);
    timeout.unref?.();
    let released = false;
    const finish = () => {
      if (released) return;
      released = true;
      clearTimeout(timeout);
      release();
    };
    request.reviewRelease = finish;
    response.once('finish', finish);
    response.once('close', () => {
      if (!response.writableEnded) controller.abort();
    });
    next();
  };
}

function authenticatedUserId(request: Request): string | undefined {
  const userId = request.authenticatedSession?.user.id;
  return typeof userId === 'string' && userId.length > 0 ? userId : undefined;
}

declare global {
  namespace Express {
    interface Request { reviewAbortSignal?: AbortSignal; reviewRelease?: () => void }
  }
}
