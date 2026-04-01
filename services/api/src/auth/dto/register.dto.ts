import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEmail, IsNotEmpty, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class RegisterDto {
  @ApiProperty({ example: 'user@example.com' })
  @IsEmail()
  @IsNotEmpty()
  email!: string;

  @ApiProperty({ example: 'securepassword' })
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  password!: string;

  @ApiPropertyOptional({ example: 'John Doe' })
  @IsString()
  @IsOptional()
  @MaxLength(100)
  name?: string;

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

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  metaEventId?: string;
}
