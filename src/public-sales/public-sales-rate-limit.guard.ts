import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import type { Request, Response } from 'express';

// Per-process limiter: deployments with multiple API replicas also need an edge-wide limit.
@Injectable()
export class PublicSalesRateLimitGuard implements CanActivate {
  private readonly windows = new Map<
    string,
    { count: number; until: number }
  >();

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    const key = request.ip ?? request.socket?.remoteAddress ?? 'unknown';
    const now = Date.now();
    for (const [ip, window] of this.windows)
      if (window.until <= now) this.windows.delete(ip);
    const window = this.windows.get(key);
    if (
      (!window && this.windows.size >= 10000) ||
      (window && window.count >= 20)
    ) {
      context
        .switchToHttp()
        .getResponse<Response>()
        .setHeader('Retry-After', '60');
      throw new HttpException(
        {
          error_code: 'SALE_RATE_LIMITED',
          message: 'Bạn thao tác quá nhanh. Vui lòng thử lại sau một phút.',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    this.windows.set(key, {
      count: (window?.count ?? 0) + 1,
      until: window?.until ?? now + 60000,
    });
    return true;
  }
}
