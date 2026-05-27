import { z } from 'zod';

import { StaffAssignmentPolicySchema } from './staff.js';

export const SalonServiceSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1).max(100),
  description: z.string().max(500).nullable(),
  price: z.string(), // Decimal comes as string from Prisma
  durationMinutes: z.number().int().positive(),
  isActive: z.boolean(),
  salonId: z.string().uuid(),
  provider: z.string().nullable(), // BookingProvider enum or null for manual services
  externalServiceId: z.string().nullable(), // Provider-native ID (Calendly URI, Square catalog ID)
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type SalonService = z.infer<typeof SalonServiceSchema>;

export const SalonSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1).max(100),
  description: z.string().max(500).nullable(),
  phone: z.string().max(20).nullable(),
  address: z.string().max(500).nullable(),
  timezone: z.string(),
  currency: z.string().length(3).optional(),
  tone: z.string().max(500).nullable(),
  businessHours: z.unknown().nullable(),
  staffAssignmentPolicy: StaffAssignmentPolicySchema.optional(),
  userId: z.string().uuid(),
  createdAt: z.string(),
  updatedAt: z.string(),
  services: z.array(SalonServiceSchema).optional(),
});

export type Salon = z.infer<typeof SalonSchema>;

export const CreateSalonRequestSchema = z.object({
  name: z.string().min(1).max(100),
  description: z.string().max(500).optional(),
  phone: z.string().max(20).optional(),
  address: z.string().max(500).optional(),
  timezone: z.string().default('UTC'),
  currency: z.string().length(3).optional(),
  tone: z.string().max(500).optional(),
  businessHours: z.unknown().optional(),
});

export type CreateSalonRequest = z.infer<typeof CreateSalonRequestSchema>;

export const UpdateSalonRequestSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  description: z.string().max(500).optional(),
  phone: z.string().max(20).optional(),
  address: z.string().max(500).optional(),
  timezone: z.string().optional(),
  currency: z.string().length(3).optional(),
  tone: z.string().max(500).optional(),
  businessHours: z.unknown().optional(),
  staffAssignmentPolicy: StaffAssignmentPolicySchema.optional(),
  emailOnHandoff: z.boolean().optional(),
  emailOnBooking: z.boolean().optional(),
  aiAutoReplyEnabled: z.boolean().optional(),
  aiReengageMinutes: z.number().int().min(0).max(1440).optional(),
});

export type UpdateSalonRequest = z.infer<typeof UpdateSalonRequestSchema>;

export const CreateSalonServiceRequestSchema = z.object({
  name: z.string().min(1).max(100),
  description: z.string().max(500).optional(),
  price: z
    .string()
    .regex(/^\d+(\.\d{1,2})?$/, 'Price must be a positive decimal with up to 2 decimal places'),
  durationMinutes: z.number().int().positive(),
  isActive: z.boolean().default(true),
});

export type CreateSalonServiceRequest = z.infer<typeof CreateSalonServiceRequestSchema>;

export const UpdateSalonServiceRequestSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  description: z.string().max(500).optional(),
  price: z
    .string()
    .regex(/^\d+(\.\d{1,2})?$/, 'Price must be a positive decimal with up to 2 decimal places')
    .optional(),
  durationMinutes: z.number().int().positive().optional(),
  isActive: z.boolean().optional(),
});

export type UpdateSalonServiceRequest = z.infer<typeof UpdateSalonServiceRequestSchema>;
