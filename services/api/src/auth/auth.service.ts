import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { OAuth2Client } from 'google-auth-library';
import * as bcrypt from 'bcrypt';
import * as crypto from 'crypto';
import type { User } from '@prisma/client';
import type { AuthUserSubscription, JwtPayload } from '@receptionist/shared';
import { ErrorCodes } from '@receptionist/shared';
import type { AppConfig } from '../config/configuration.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { UsersService } from '../users/users.service.js';
import { MetaConversionsService } from '../modules/meta/meta-conversions.service.js';
import type { MetaContextDto } from '../modules/meta/dto/meta-context.dto.js';
import { EmailService } from '../modules/email/email.service.js';

interface AuthResult {
  token: string;
  user: {
    id: string;
    email: string;
    name: string | null;
    avatarUrl: string | null;
    role: string;
    activeSubscriptionCount: number;
    subscriptions: AuthUserSubscription[];
  };
  isNewUser: boolean;
  metaEventId?: string | null;
}

function splitName(name: string | null): { firstName?: string; lastName?: string } {
  if (!name) return {};
  const parts = name.trim().split(/\s+/);
  return {
    firstName: parts[0],
    lastName: parts.length > 1 ? parts.slice(1).join(' ') : undefined,
  };
}

const BCRYPT_ROUNDS = 12;
const RESET_TOKEN_EXPIRY_MS = 60 * 60 * 1000; // 1 hour

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private readonly googleClient: OAuth2Client;

  constructor(
    private readonly usersService: UsersService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService<AppConfig, true>,
    private readonly prisma: PrismaService,
    private readonly metaConversionsService: MetaConversionsService,
    private readonly emailService: EmailService,
  ) {
    this.googleClient = new OAuth2Client(
      this.configService.get('google.clientId', { infer: true }),
    );
  }

  /** Register a new user with email and password. */
  async register(
    email: string,
    password: string,
    name?: string,
    meta?: MetaContextDto,
  ): Promise<AuthResult> {
    const existing = await this.usersService.findByEmail(email);
    if (existing) {
      throw new ConflictException(ErrorCodes.AUTH.EMAIL_ALREADY_EXISTS);
    }

    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    const user = await this.usersService.createWithPassword({
      email,
      name: name ?? null,
      passwordHash,
    });

    return this.buildAuthResult(user, true, meta);
  }

  /** Authenticate a user with email and password. */
  async loginWithEmail(
    email: string,
    password: string,
    meta?: MetaContextDto,
  ): Promise<AuthResult> {
    const user = await this.usersService.findByEmail(email);
    if (!user?.passwordHash) {
      throw new UnauthorizedException(ErrorCodes.AUTH.INVALID_CREDENTIALS);
    }

    const isValid = await bcrypt.compare(password, user.passwordHash);
    if (!isValid) {
      throw new UnauthorizedException(ErrorCodes.AUTH.INVALID_CREDENTIALS);
    }

    return this.buildAuthResult(user, false, meta);
  }

  /** Verify a Google ID token, find or create the user, and return a JWT. */
  async validateGoogleToken(idToken: string, meta?: MetaContextDto): Promise<AuthResult> {
    const ticket = await this.googleClient
      .verifyIdToken({
        idToken,
        audience: this.configService.get('google.clientId', { infer: true }),
      })
      .catch(() => {
        throw new UnauthorizedException(ErrorCodes.AUTH.GOOGLE_AUTH_FAILED);
      });

    const payload = ticket.getPayload();
    if (!payload?.sub || !payload.email) {
      throw new UnauthorizedException(ErrorCodes.AUTH.GOOGLE_AUTH_FAILED);
    }

    return this.findOrCreateGoogleUser(
      payload.sub,
      payload.email,
      payload.name,
      payload.picture,
      meta,
    );
  }

  /** Exchange a Google authorization code for tokens, then find or create the user. */
  async exchangeGoogleCode(code: string, meta?: MetaContextDto): Promise<AuthResult> {
    const clientId = this.configService.get('google.clientId', { infer: true });
    const clientSecret = this.configService.get('google.clientSecret', { infer: true });
    const frontendUrl = this.configService.get('frontendUrl', { infer: true });

    const redirectUri = new URL(
      '/api/auth/google/redirect',
      frontendUrl.replace('://app.', '://api.'),
    ).toString();

    const tokenClient = new OAuth2Client(clientId, clientSecret, redirectUri);

    const { tokens } = await tokenClient.getToken(code).catch(() => {
      throw new UnauthorizedException(ErrorCodes.AUTH.GOOGLE_AUTH_FAILED);
    });

    if (!tokens.id_token) {
      throw new UnauthorizedException(ErrorCodes.AUTH.GOOGLE_AUTH_FAILED);
    }

    const ticket = await tokenClient
      .verifyIdToken({
        idToken: tokens.id_token,
        audience: clientId,
      })
      .catch(() => {
        throw new UnauthorizedException(ErrorCodes.AUTH.GOOGLE_AUTH_FAILED);
      });

    const payload = ticket.getPayload();
    if (!payload?.sub || !payload.email) {
      throw new UnauthorizedException(ErrorCodes.AUTH.GOOGLE_AUTH_FAILED);
    }

    return this.findOrCreateGoogleUser(
      payload.sub,
      payload.email,
      payload.name,
      payload.picture,
      meta,
    );
  }

  private async findOrCreateGoogleUser(
    googleId: string,
    email: string,
    name?: string | null,
    avatarUrl?: string | null,
    meta?: MetaContextDto,
  ): Promise<AuthResult> {
    let user = await this.usersService.findByGoogleId(googleId);
    let isNewUser = false;

    if (!user) {
      user = await this.usersService.create({
        email,
        name: name ?? null,
        avatarUrl: avatarUrl ?? null,
        googleId,
      });
      isNewUser = true;
    }

    return this.buildAuthResult(user, isNewUser, meta);
  }

  /** Generate a password reset token, store it hashed, and send the reset email. */
  async forgotPassword(email: string): Promise<void> {
    const user = await this.usersService.findByEmail(email);

    // Always return silently to prevent user enumeration
    if (!user || !user.passwordHash) {
      return;
    }

    // Delete any existing tokens for this user
    await this.prisma.passwordResetToken.deleteMany({
      where: { userId: user.id },
    });

    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');

    await this.prisma.passwordResetToken.create({
      data: {
        userId: user.id,
        tokenHash,
        expiresAt: new Date(Date.now() + RESET_TOKEN_EXPIRY_MS),
      },
    });

    await this.emailService.sendPasswordResetEmail(user.email, rawToken);
  }

  /** Validate a reset token, update the user password, and delete the token. */
  async resetPassword(rawToken: string, newPassword: string): Promise<void> {
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');

    const resetToken = await this.prisma.passwordResetToken.findFirst({
      where: { tokenHash },
    });

    if (!resetToken) {
      throw new BadRequestException(ErrorCodes.AUTH.RESET_TOKEN_INVALID);
    }

    if (resetToken.expiresAt < new Date()) {
      await this.prisma.passwordResetToken.delete({ where: { id: resetToken.id } });
      throw new BadRequestException(ErrorCodes.AUTH.RESET_TOKEN_EXPIRED);
    }

    const passwordHash = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);

    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: resetToken.userId },
        data: { passwordHash },
      }),
      this.prisma.passwordResetToken.deleteMany({
        where: { userId: resetToken.userId },
      }),
    ]);
  }

  /** Validate a JWT payload by looking up the user. */
  async validateJwtUser(payload: JwtPayload): Promise<User | null> {
    return this.usersService.findById(payload.sub);
  }

  private async buildAuthResult(
    user: User,
    isNewUser: boolean,
    meta?: MetaContextDto,
  ): Promise<AuthResult> {
    const metaEventId = meta?.metaEventId ?? null;

    const { firstName, lastName } = splitName(user.name);

    if (isNewUser) {
      void this.metaConversionsService
        .sendCompleteRegistrationEvent({
          email: user.email,
          userId: user.id,
          firstName,
          lastName,
          ...meta,
        })
        .catch(() => null);
    } else if (meta) {
      void this.metaConversionsService
        .sendLeadEvent({
          email: user.email,
          userId: user.id,
          firstName,
          lastName,
          ...meta,
        })
        .catch(() => null);
    }

    const jwtPayload: JwtPayload = { sub: user.id, email: user.email };
    const token = await this.jwtService.signAsync(jwtPayload);

    const subscriptions = await this.prisma.subscription.findMany({
      where: { userId: user.id },
    });

    const activeSubscriptions = subscriptions.filter(
      (s) => !['canceled', 'unpaid'].includes(s.status),
    );

    return {
      token,
      isNewUser,
      metaEventId,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        avatarUrl: user.avatarUrl,
        role: user.role,
        activeSubscriptionCount: activeSubscriptions.length,
        subscriptions: subscriptions.map((s) => ({
          id: s.id,
          cancelAtPeriodEnd: s.cancelAtPeriodEnd,
          currentPeriodEnd: s.currentPeriodEnd.toISOString(),
          cancelAt: s.cancelAt?.toISOString() ?? null,
          status: s.status,
          trialStart: s.trialStart?.toISOString() ?? null,
          trialEnd: s.trialEnd?.toISOString() ?? null,
        })),
      },
    };
  }
}
