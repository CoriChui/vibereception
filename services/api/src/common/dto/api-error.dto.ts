import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class ApiErrorItemDto {
  @ApiProperty()
  code!: string;

  @ApiProperty()
  message!: string;

  @ApiPropertyOptional()
  field?: string;
}

export class ApiErrorDto {
  @ApiProperty({ type: [ApiErrorItemDto] })
  errors!: ApiErrorItemDto[];
}
