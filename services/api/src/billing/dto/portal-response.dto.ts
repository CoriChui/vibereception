import { ApiProperty } from '@nestjs/swagger';

export class PortalResponseDto {
  @ApiProperty()
  url!: string;

  static fromUrl(url: string): PortalResponseDto {
    const dto = new PortalResponseDto();
    dto.url = url;
    return dto;
  }
}
