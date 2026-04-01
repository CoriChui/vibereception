import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsNotEmpty, IsOptional, IsString } from 'class-validator';

export class CreateCheckoutDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  priceId!: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  fbp?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  fbc?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  utm_source?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  utm_medium?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  utm_campaign?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  utm_term?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  utm_content?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  eventSourceUrl?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  gaClientId?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  gaSessionId?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  gclid?: string;
}
