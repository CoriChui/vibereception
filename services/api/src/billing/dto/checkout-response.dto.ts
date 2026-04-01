import { ApiProperty } from '@nestjs/swagger';

export class CheckoutResponseDto {
  @ApiProperty()
  url!: string;

  static fromUrl(url: string): CheckoutResponseDto {
    const dto = new CheckoutResponseDto();
    dto.url = url;
    return dto;
  }
}
