import { randomBytes } from 'crypto';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Logger,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ApiBearerAuth,
  ApiExcludeEndpoint,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { User } from '@prisma/client';
import type { Request, Response } from 'express';
import type { AppConfig } from '../config/configuration.js';
import { extractClientIp } from '../common/extract-client-ip.js';
import { ApiResponseDto } from '../common/dto/api-response.dto.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuthService } from './auth.service.js';
import { CurrentUser } from './decorators/current-user.decorator.js';
import { AuthResponseDto, AuthUserDto } from './dto/auth-response.dto.js';
import { GoogleAuthDto } from './dto/google-auth.dto.js';
import { RegisterDto } from './dto/register.dto.js';
import { LoginDto } from './dto/login.dto.js';
import { ForgotPasswordDto } from './dto/forgot-password.dto.js';
import { ResetPasswordDto } from './dto/reset-password.dto.js';
import { UpdateLocaleDto } from './dto/update-locale.dto.js';
import { JwtAuthGuard } from './guards/jwt-auth.guard.js';

const COOKIE_NAME = 'receptionist_token';

function cookieOptions(isProduction: boolean) {
  return {
    httpOnly: true,
    secure: isProduction,
    sameSite: 'lax' as const,
    maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
    path: '/',
    ...(isProduction && { domain: '.vibereception.com' }),
  };
}

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  private readonly logger = new Logger(AuthController.name);

  constructor(
    private readonly authService: AuthService,
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService<AppConfig, true>,
  ) {}

  @Post('register')
  @ApiOperation({ summary: 'Register with email and password' })
  @ApiResponse({ status: 201, type: AuthResponseDto })
  @ApiResponse({ status: 400 })
  @ApiResponse({ status: 409 })
  async register(
    @Body() dto: RegisterDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ApiResponseDto<AuthResponseDto>> {
    const result = await this.authService.register(dto.email, dto.password, dto.name, {
      fbp: dto.fbp,
      fbc: dto.fbc,
      clientIp: extractClientIp(req),
      userAgent: req.get('user-agent'),
      utm_source: dto.utm_source,
      utm_medium: dto.utm_medium,
      utm_campaign: dto.utm_campaign,
      utm_term: dto.utm_term,
      utm_content: dto.utm_content,
      eventSourceUrl: dto.eventSourceUrl,
      gaClientId: dto.gaClientId,
      gclid: dto.gclid,
      metaEventId: dto.metaEventId,
    });
    res.cookie(COOKIE_NAME, result.token, cookieOptions(process.env.NODE_ENV === 'production'));
    return ApiResponseDto.ok(result);
  }

  @Post('login')
  @HttpCode(200)
  @ApiOperation({ summary: 'Sign in with email and password' })
  @ApiResponse({ status: 200, type: AuthResponseDto })
  @ApiResponse({ status: 400 })
  @ApiResponse({ status: 401 })
  async login(
    @Body() dto: LoginDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ApiResponseDto<AuthResponseDto>> {
    const result = await this.authService.loginWithEmail(dto.email, dto.password, {
      fbp: dto.fbp,
      fbc: dto.fbc,
      clientIp: extractClientIp(req),
      userAgent: req.get('user-agent'),
      utm_source: dto.utm_source,
      utm_medium: dto.utm_medium,
      utm_campaign: dto.utm_campaign,
      utm_term: dto.utm_term,
      utm_content: dto.utm_content,
      eventSourceUrl: dto.eventSourceUrl,
      gaClientId: dto.gaClientId,
      gclid: dto.gclid,
      metaEventId: dto.metaEventId,
    });
    res.cookie(COOKIE_NAME, result.token, cookieOptions(process.env.NODE_ENV === 'production'));
    return ApiResponseDto.ok(result);
  }

  @Post('google')
  @ApiOperation({ summary: 'Authenticate with Google ID token' })
  @ApiResponse({ status: 201, type: AuthResponseDto })
  @ApiResponse({ status: 400 })
  @ApiResponse({ status: 401 })
  async googleAuth(
    @Body() dto: GoogleAuthDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ApiResponseDto<AuthResponseDto>> {
    const result = await this.authService.validateGoogleToken(dto.idToken, {
      fbp: dto.fbp,
      fbc: dto.fbc,
      clientIp: extractClientIp(req),
      userAgent: req.get('user-agent'),
      utm_source: dto.utm_source,
      utm_medium: dto.utm_medium,
      utm_campaign: dto.utm_campaign,
      utm_term: dto.utm_term,
      utm_content: dto.utm_content,
      eventSourceUrl: dto.eventSourceUrl,
      gaClientId: dto.gaClientId,
      gclid: dto.gclid,
      metaEventId: dto.metaEventId,
    });
    res.cookie(COOKIE_NAME, result.token, cookieOptions(process.env.NODE_ENV === 'production'));
    return ApiResponseDto.ok(result);
  }

  @Get('google/redirect')
  @ApiExcludeEndpoint()
  async googleRedirect(
    @Query('code') code: string,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const frontendUrl = this.configService.get('frontendUrl', { infer: true });
    const isProduction = process.env.NODE_ENV === 'production';

    try {
      const result = await this.authService.exchangeGoogleCode(code, {
        clientIp: extractClientIp(req),
        userAgent: req.get('user-agent'),
      });
      res.cookie(COOKIE_NAME, result.token, cookieOptions(isProduction));
      res.redirect(302, `${frontendUrl}/dashboard`);
    } catch (error) {
      this.logger.error('Google OAuth redirect failed', error);
      res.redirect(302, `${frontendUrl}/login?error=google_auth_failed`);
    }
  }

  @Get('instagram/url')
  @ApiOperation({ summary: 'Get Instagram OAuth authorization URL for sign-in' })
  @ApiResponse({ status: 200 })
  getInstagramAuthUrl(): ApiResponseDto<{ url: string }> {
    const appId = this.configService.get('instagram.appId', { infer: true });
    const callbackUrl = this.configService.get('instagram.callbackUrl', { infer: true });
    // Auth-mode state prefix lets the existing /api/instagram/callback distinguish
    // sign-in flows from the connect-account flow (which uses a salonId as state).
    const csrf = randomBytes(16).toString('hex');
    const state = `auth:${csrf}`;
    const params = new URLSearchParams({
      client_id: appId,
      redirect_uri: callbackUrl,
      scope:
        'instagram_business_basic,instagram_business_manage_messages,instagram_business_manage_comments',
      response_type: 'code',
      state,
    });
    return ApiResponseDto.ok({
      url: `https://www.instagram.com/oauth/authorize?${params.toString()}`,
    });
  }

  @Post('forgot-password')
  @HttpCode(200)
  @ApiOperation({ summary: 'Request a password reset email' })
  @ApiResponse({ status: 200 })
  @ApiResponse({ status: 400 })
  async forgotPassword(@Body() dto: ForgotPasswordDto): Promise<ApiResponseDto<null>> {
    await this.authService.forgotPassword(dto.email);
    return ApiResponseDto.ok(null);
  }

  @Post('reset-password')
  @HttpCode(200)
  @ApiOperation({ summary: 'Reset password using a valid token' })
  @ApiResponse({ status: 200 })
  @ApiResponse({ status: 400 })
  async resetPassword(@Body() dto: ResetPasswordDto): Promise<ApiResponseDto<null>> {
    await this.authService.resetPassword(dto.token, dto.password);
    return ApiResponseDto.ok(null);
  }

  @Post('logout')
  @HttpCode(200)
  @ApiOperation({ summary: 'Sign out and clear session cookie' })
  @ApiResponse({ status: 200 })
  logout(@Res({ passthrough: true }) res: Response): ApiResponseDto<null> {
    const isProduction = process.env.NODE_ENV === 'production';
    res.clearCookie(COOKIE_NAME, {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      secure: isProduction,
      ...(isProduction && { domain: '.vibereception.com' }),
    });
    return ApiResponseDto.ok(null);
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get current authenticated user' })
  @ApiResponse({ status: 200, type: AuthUserDto })
  @ApiResponse({ status: 401 })
  async me(@CurrentUser() user: User): Promise<ApiResponseDto<AuthUserDto>> {
    const subscriptions = await this.prisma.subscription.findMany({
      where: { userId: user.id },
    });

    const activeSubscriptions = subscriptions.filter(
      (s) => !['canceled', 'unpaid'].includes(s.status),
    );

    return ApiResponseDto.ok({
      id: user.id,
      email: user.email,
      name: user.name,
      avatarUrl: user.avatarUrl,
      role: user.role,
      locale: user.locale,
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
    });
  }

  @Patch('locale')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update the current user UI language preference' })
  @ApiResponse({ status: 200 })
  @ApiResponse({ status: 401 })
  async updateLocale(
    @CurrentUser() user: User,
    @Body() dto: UpdateLocaleDto,
  ): Promise<ApiResponseDto<{ locale: string }>> {
    await this.prisma.user.update({
      where: { id: user.id },
      data: { locale: dto.locale },
    });
    return ApiResponseDto.ok({ locale: dto.locale });
  }
}
