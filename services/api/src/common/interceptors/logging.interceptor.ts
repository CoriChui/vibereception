import { CallHandler, ExecutionContext, Injectable, Logger, NestInterceptor } from '@nestjs/common';
import type { Request } from 'express';
import { Observable, tap } from 'rxjs';

interface AuthenticatedUser {
  id: string;
}

@Injectable()
export class LoggingInterceptor implements NestInterceptor {
  private readonly logger = new Logger('HTTP');

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<Request>();
    const { method, url, ip } = request;
    const userAgent = request.get('user-agent') ?? '';
    const contentType = request.get('content-type') ?? '';
    const body =
      method !== 'GET' ? (request.body as Record<string, unknown> | undefined) : undefined;
    const start = Date.now();

    return next.handle().pipe(
      tap(() => {
        const duration = Date.now() - start;
        const response = context.switchToHttp().getResponse<{ statusCode: number }>();
        const userId = (request.user as AuthenticatedUser | undefined)?.id ?? 'anonymous';

        const parts = [
          `${method} ${url} ${response.statusCode} ${duration}ms`,
          `userId=${userId}`,
          `ip=${ip}`,
          `ua="${userAgent}"`,
          `content-type="${contentType}"`,
        ];
        if (body) {
          parts.push(`body=${JSON.stringify(body)}`);
        }
        this.logger.log(parts.join(' | '));
      }),
    );
  }
}
