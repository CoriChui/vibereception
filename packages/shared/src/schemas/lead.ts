import { z } from 'zod';

export const LeadStatus = {
  NEW: 'NEW',
  ENGAGED: 'ENGAGED',
  BOOKED: 'BOOKED',
  LOST: 'LOST',
} as const;

export type LeadStatus = (typeof LeadStatus)[keyof typeof LeadStatus];

export const LeadLostReason = {
  PRICE: 'PRICE',
  TIMING: 'TIMING',
  NO_RESPONSE: 'NO_RESPONSE',
  COMPETITOR: 'COMPETITOR',
  OTHER: 'OTHER',
} as const;

export type LeadLostReason = (typeof LeadLostReason)[keyof typeof LeadLostReason];

export const LeadSchema = z.object({
  id: z.string().uuid(),
  salonId: z.string().uuid(),
  externalUserId: z.string(),
  externalUserName: z.string().nullable(),
  channel: z.string(),
  status: z.string(),
  lostReason: z.enum(['PRICE', 'TIMING', 'NO_RESPONSE', 'COMPETITOR', 'OTHER']).nullable(),
  notes: z.string().nullable(),
  conversationId: z.string().uuid().nullable(),
  firstContactAt: z.string(),
  lastContactAt: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type Lead = z.infer<typeof LeadSchema>;

export const UpdateLeadRequestSchema = z.object({
  status: z.enum(['NEW', 'ENGAGED', 'BOOKED', 'LOST']).optional(),
  lostReason: z
    .enum(['PRICE', 'TIMING', 'NO_RESPONSE', 'COMPETITOR', 'OTHER'])
    .nullable()
    .optional(),
  notes: z.string().nullable().optional(),
});

export type UpdateLeadRequest = z.infer<typeof UpdateLeadRequestSchema>;
