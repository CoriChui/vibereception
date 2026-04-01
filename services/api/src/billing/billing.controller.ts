import { BadRequestException, Body, Controller, Get, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';
import type { User } from '@prisma/client';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { extractClientIp } from '../common/extract-client-ip.js';
import { ApiResponseDto } from '../common/dto/api-response.dto.js';
import { BillingService } from './billing.service.js';
import { CreateCheckoutDto } from './dto/create-checkout.dto.js';
import { CheckoutResponseDto } from './dto/checkout-response.dto.js';
import { PortalResponseDto } from './dto/portal-response.dto.js';
import { PaymentMethodResponseDto } from './dto/payment-method-response.dto.js';

@ApiTags('billing')
@Controller('billing')
export class BillingController {
  constructor(private readonly billingService: BillingService) {}

  @Post('checkout')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Create Stripe checkout session' })
  @ApiResponse({ status: 201, type: CheckoutResponseDto })
  @ApiResponse({ status: 400 })
  @ApiResponse({ status: 401 })
  async createCheckout(
    @Body() dto: CreateCheckoutDto,
    @CurrentUser() user: User,
    @Req() req: Request,
  ): Promise<ApiResponseDto<CheckoutResponseDto>> {
    const url = await this.billingService.createCheckoutSession(
      user.id,
      dto.priceId,
      {
        fbp: dto.fbp,
        fbc: dto.fbc,
        clientIp: extractClientIp(req),
        userAgent: req.get('user-agent'),
        eventSourceUrl: dto.eventSourceUrl,
        gaClientId: dto.gaClientId,
        gaSessionId: dto.gaSessionId,
        gclid: dto.gclid,
      },
      {
        utm_source: dto.utm_source,
        utm_medium: dto.utm_medium,
        utm_campaign: dto.utm_campaign,
        utm_term: dto.utm_term,
        utm_content: dto.utm_content,
      },
    );
    return ApiResponseDto.ok(CheckoutResponseDto.fromUrl(url));
  }

  @Post('portal')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Create Stripe customer portal session' })
  @ApiResponse({ status: 201, type: PortalResponseDto })
  @ApiResponse({ status: 400 })
  @ApiResponse({ status: 401 })
  async createPortal(@CurrentUser() user: User): Promise<ApiResponseDto<PortalResponseDto>> {
    const url = await this.billingService.createPortalSession(user.id);
    return ApiResponseDto.ok(PortalResponseDto.fromUrl(url));
  }

  @Get('payment-methods')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List saved payment methods' })
  @ApiResponse({ status: 200, type: [PaymentMethodResponseDto] })
  @ApiResponse({ status: 401 })
  async getPaymentMethods(
    @CurrentUser() user: User,
  ): Promise<ApiResponseDto<PaymentMethodResponseDto[]>> {
    const methods = await this.billingService.getPaymentMethods(user.id);
    return ApiResponseDto.ok(methods);
  }

  @Post('webhook')
  @ApiOperation({ summary: 'Handle Stripe webhook events' })
  @ApiResponse({ status: 200 })
  @ApiResponse({ status: 400 })
  async handleWebhook(
    @Req() req: RawBodyRequest<Request>,
  ): Promise<ApiResponseDto<{ received: boolean }>> {
    const signature = req.headers['stripe-signature'] as string;
    if (!req.rawBody) {
      throw new BadRequestException('Missing raw body for webhook verification');
    }
    await this.billingService.handleWebhookEvent(req.rawBody, signature);
    return ApiResponseDto.ok({ received: true });
  }
}
