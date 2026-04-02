import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import type { User } from '@prisma/client';
import { ErrorCodes } from '@receptionist/shared';
import { PrismaService } from '../../prisma/prisma.service.js';

const INACTIVE_STATUSES = ['canceled', 'unpaid', 'incomplete_expired'];

@Injectable()
export class SubscriptionGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request & { user?: User }>();
    const user = request.user;

    const subscription = await this.prisma.subscription.findFirst({
      where: {
        userId: user!.id,
        status: { notIn: INACTIVE_STATUSES },
      },
    });

    if (!subscription) {
      throw new ForbiddenException({
        errors: [
          {
            code: ErrorCodes.BILLING.SUBSCRIPTION_REQUIRED,
            message: 'An active subscription is required to access this resource',
          },
        ],
      });
    }

    if (
      subscription.status === 'trialing' &&
      subscription.trialEnd !== null &&
      subscription.trialEnd < new Date()
    ) {
      throw new ForbiddenException({
        errors: [
          {
            code: ErrorCodes.BILLING.SUBSCRIPTION_REQUIRED,
            message: 'Your trial has expired. Please upgrade to continue.',
          },
        ],
      });
    }

    return true;
  }
}
