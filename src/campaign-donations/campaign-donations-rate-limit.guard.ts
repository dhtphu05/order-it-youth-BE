import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import type { Request, Response } from 'express';

const WINDOW_MS = 60_000;

/** Per-process defense. Apply limits at the edge too when running multiple replicas. */
@Injectable()
export class CampaignDonationsRateLimitGuard implements CanActivate {
  private readonly windows = new Map<
    string,
    { count: number; until: number }
  >();
  private nextCleanup = 0;

  canActivate(context: ExecutionContext): boolean {
    const http = context.switchToHttp();
    const request = http.getRequest<Request>();
    const key = `${request.ip ?? request.socket.remoteAddress ?? 'unknown'}:${context.getHandler().name}`;
    const limit = request.method === 'POST' ? 20 : 60;
    const now = Date.now();
    if (now >= this.nextCleanup) {
      for (const [id, window] of this.windows) {
        if (window.until <= now) this.windows.delete(id);
      }
      this.nextCleanup = now + WINDOW_MS;
    }
    const candidate = this.windows.get(key);
    const window = candidate && candidate.until > now ? candidate : undefined;
    if (
      (window && window.count >= limit) ||
      (!candidate && this.windows.size >= 10_000)
    ) {
      http.getResponse<Response>().setHeader('Retry-After', '60');
      throw new HttpException(
        'Bạn thao tác quá nhanh. Vui lòng thử lại sau một phút.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    this.windows.set(key, {
      count: (window?.count ?? 0) + 1,
      until: window?.until ?? now + WINDOW_MS,
    });
    return true;
  }
}
