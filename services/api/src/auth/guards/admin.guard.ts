import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import type { User } from '@prisma/client';

/**
 * Restricts a route to users with the ADMIN role. Must run AFTER JwtAuthGuard
 * so `request.user` (the full Prisma User, incl. `role`) is populated.
 */
@Injectable()
export class AdminGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request & { user?: User }>();
    if (request.user?.role !== 'ADMIN') {
      throw new ForbiddenException({
        errors: [{ code: 'AUTH.FORBIDDEN', message: 'Admin access required' }],
      });
    }
    return true;
  }
}
