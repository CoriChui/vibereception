import { z } from 'zod';

export const CalendlyConnectionSchema = z.object({
  id: z.string().uuid(),
  salonId: z.string().uuid(),
  calendlyUserId: z.string(),
  calendlyUsername: z.string().nullable(),
  organizationUri: z.string(),
  connectedAt: z.string(),
  updatedAt: z.string(),
});

export type CalendlyConnection = z.infer<typeof CalendlyConnectionSchema>;
