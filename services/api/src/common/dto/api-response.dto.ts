interface PaginationMetaDto {
  total: number;
  offset: number;
  limit: number;
}

interface ResponseMeta {
  pagination?: PaginationMetaDto;
}

export class ApiResponseDto<T> {
  data: T;
  meta?: ResponseMeta;

  constructor(data: T, meta?: ResponseMeta) {
    this.data = data;
    this.meta = meta;
  }

  static ok<T>(data: T): ApiResponseDto<T> {
    return new ApiResponseDto(data);
  }

  static paginated<T>(data: T, total: number, offset: number, limit: number): ApiResponseDto<T> {
    return new ApiResponseDto(data, {
      pagination: { total, offset, limit },
    });
  }
}
