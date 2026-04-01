import { z } from 'zod';

export const PaginationMetaSchema = z.object({
  total: z.number().int().nonnegative(),
  offset: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
});

export type PaginationMeta = z.infer<typeof PaginationMetaSchema>;

export const ApiResponseSchema = <T extends z.ZodTypeAny>(dataSchema: T) =>
  z.object({
    data: dataSchema,
    meta: z
      .object({
        pagination: PaginationMetaSchema.optional(),
      })
      .optional(),
  });

export type ApiResponse<T> = {
  data: T;
  meta?: {
    pagination?: PaginationMeta;
  };
};

export const ApiErrorItemSchema = z.object({
  code: z.string(),
  message: z.string(),
  field: z.string().optional(),
});

export type ApiErrorItem = z.infer<typeof ApiErrorItemSchema>;

export const ApiErrorSchema = z.object({
  errors: z.array(ApiErrorItemSchema),
});

export type ApiError = z.infer<typeof ApiErrorSchema>;
