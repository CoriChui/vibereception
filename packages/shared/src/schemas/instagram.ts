import { z } from 'zod';

export const InstagramConnectionSchema = z.object({
  id: z.string().uuid(),
  salonId: z.string().uuid(),
  instagramAccountId: z.string(),
  instagramUsername: z.string().nullable(),
  pageId: z.string(),
  connectedAt: z.string(),
  updatedAt: z.string(),
});

export type InstagramConnection = z.infer<typeof InstagramConnectionSchema>;
