import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';

const SUPPORTED_LOCALES = ['en', 'ru', 'uz'] as const;

export class UpdateLocaleDto {
  @ApiProperty({ enum: SUPPORTED_LOCALES, example: 'ru' })
  @IsIn(SUPPORTED_LOCALES)
  locale!: (typeof SUPPORTED_LOCALES)[number];
}
