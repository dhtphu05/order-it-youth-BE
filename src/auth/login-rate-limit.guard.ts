import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import type { Request, Response } from 'express';

const WINDOW_MS = 60_000;
const MAX_TRACKED_KEYS = 10_000;
const SEEDED_ACCOUNT_EMAIL = /^([a-z][a-z0-9]{0,59})@itbestseller\.invalid$/;

// Limits are per process. A deployment with multiple replicas also needs a shared limit.
@Injectable()
export class LoginRateLimitGuard implements CanActivate {
  private readonly windows = new Map<
    string,
    { count: number; until: number }
  >();
  private nextCleanup = 0;

  canActivate(context: ExecutionContext): boolean {
    const http = context.switchToHttp();
    const request =
      http.getRequest<Request<unknown, unknown, { email?: unknown }>>();
    const now = Date.now();
    if (now >= this.nextCleanup) {
      for (const [key, window] of this.windows) {
        if (window.until <= now) this.windows.delete(key);
      }
      this.nextCleanup = now + WINDOW_MS;
    }

    const ip = request.ip ?? request.socket?.remoteAddress ?? 'unknown';
    const email = request.body?.email;
    const trimmedEmail = typeof email === 'string' ? email.trim() : '';
    const login = trimmedEmail.length <= 180 ? trimmedEmail.toLowerCase() : '';
    const identifier = SEEDED_ACCOUNT_EMAIL.exec(login)?.[1] ?? login;
    const retryAfter =
      this.recordAttempt(`ip:${ip}`, 150, now) ||
      (identifier ? this.recordAttempt(`login:${identifier}`, 8, now) : 0);

    if (retryAfter) {
      http.getResponse<Response>().setHeader('Retry-After', String(retryAfter));
      throw new HttpException(
        'Bạn đã thử đăng nhập nhiều lần. Vui lòng thử lại sau.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    return true;
  }

  private recordAttempt(key: string, limit: number, now: number): number {
    const storedWindow = this.windows.get(key);
    const window =
      storedWindow && storedWindow.until > now ? storedWindow : undefined;
    if (window && window.count >= limit) {
      return Math.ceil((window.until - now) / 1_000);
    }
    if (!storedWindow && this.windows.size >= MAX_TRACKED_KEYS) {
      return Math.ceil((this.nextCleanup - now) / 1_000);
    }
    this.windows.set(key, {
      count: (window?.count ?? 0) + 1,
      until: window?.until ?? now + WINDOW_MS,
    });
    return 0;
  }
}
