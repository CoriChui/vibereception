import { z } from 'zod';

export const LeadStatus = {
  NEW: 'NEW',
  ENGAGED: 'ENGAGED',
  BOOKED: 'BOOKED',
  LOST: 'LOST',
} as const;

export type LeadStatus = (typeof LeadStatus)[keyof typeof LeadStatus];

export const LeadSchema = z.object({
  id: z.string().uuid(),
  salonId: z.string().uuid(),
  externalUserId: z.string(),
  externalUserName: z.string().nullable(),
  channel: z.string(),
  status: z.string(),
  firstContactAt: z.string(),
  lastContactAt: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type Lead = z.infer<typeof LeadSchema>;

export const UpdateLeadRequestSchema = z.object({
  status: z.enum(['NEW', 'ENGAGED', 'BOOKED', 'LOST']).optional(),
});

export type UpdateLeadRequest = z.infer<typeof UpdateLeadRequestSchema>;
