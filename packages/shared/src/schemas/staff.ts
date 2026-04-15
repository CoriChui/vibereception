import { z } from 'zod';

export const StaffAssignmentPolicySchema = z.enum([
  'ASK_CUSTOMER',
  'LEAVE_UNASSIGNED',
  'AUTO_LEAST_BOOKED',
]);
export type StaffAssignmentPolicy = z.infer<typeof StaffAssignmentPolicySchema>;

// Instagram handles: alphanumeric + underscores + dots, no @ prefix,
// max 30 chars per Instagram's own rules.
const InstagramHandleSchema = z
  .string()
  .regex(/^[a-zA-Z0-9._]{1,30}$/, 'Invalid Instagram handle')
  .optional()
  .nullable();

export const StaffMemberSchema = z.object({
  id: z.string().uuid(),
  salonId: z.string().uuid(),
  name: z.string().min(1).max(100),
  role: z.string().max(100).nullable(),
  instagramHandle: z.string().max(30).nullable(),
  isActive: z.boolean(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type StaffMember = z.infer<typeof StaffMemberSchema>;

export const StaffServiceAssignmentSchema = z.object({
  id: z.string().uuid(),
  staffMemberId: z.string().uuid(),
  salonServiceId: z.string().uuid(),
});
export type StaffServiceAssignment = z.infer<typeof StaffServiceAssignmentSchema>;

export const CreateStaffMemberSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(100),
  role: z.string().trim().max(100).optional(),
  instagramHandle: InstagramHandleSchema,
});
export type CreateStaffMemberRequest = z.infer<typeof CreateStaffMemberSchema>;

export const UpdateStaffMemberSchema = CreateStaffMemberSchema.partial().extend({
  isActive: z.boolean().optional(),
});
export type UpdateStaffMemberRequest = z.infer<typeof UpdateStaffMemberSchema>;

export const AssignServicesSchema = z.object({
  serviceIds: z.array(z.string().uuid()),
});
export type AssignServicesRequest = z.infer<typeof AssignServicesSchema>;

// Lightweight staff reference returned on booking responses.
export const StaffMemberRefSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
});
export type StaffMemberRef = z.infer<typeof StaffMemberRefSchema>;

// ── Per-staff availability ──────────────────────────────────────────

// HH:MM 24h format, 15-min granularity enforced at the UI level.
const TimeStringSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Time must be HH:MM');

export const StaffAvailabilitySchema = z.object({
  id: z.string().uuid(),
  staffMemberId: z.string().uuid(),
  dayOfWeek: z.number().int().min(0).max(6),
  open: z.boolean(),
  startTime: TimeStringSchema,
  endTime: TimeStringSchema,
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type StaffAvailability = z.infer<typeof StaffAvailabilitySchema>;

export const CreateStaffAvailabilitySchema = z
  .object({
    dayOfWeek: z.number().int().min(0).max(6),
    open: z.boolean().default(true),
    startTime: TimeStringSchema,
    endTime: TimeStringSchema,
  })
  .refine((v) => !v.open || v.startTime < v.endTime, {
    message: 'startTime must be earlier than endTime',
    path: ['endTime'],
  });
export type CreateStaffAvailabilityRequest = z.infer<typeof CreateStaffAvailabilitySchema>;

export const ReplaceStaffAvailabilitySchema = z.object({
  availability: z.array(CreateStaffAvailabilitySchema).max(7),
});
export type ReplaceStaffAvailabilityRequest = z.infer<typeof ReplaceStaffAvailabilitySchema>;

export const StaffTimeOffSchema = z.object({
  id: z.string().uuid(),
  staffMemberId: z.string().uuid(),
  startAt: z.string().datetime(),
  endAt: z.string().datetime(),
  reason: z.string().nullable(),
  createdAt: z.string().datetime(),
});
export type StaffTimeOff = z.infer<typeof StaffTimeOffSchema>;

export const CreateStaffTimeOffSchema = z
  .object({
    startAt: z.string().datetime(),
    endAt: z.string().datetime(),
    reason: z.string().trim().max(200).optional(),
  })
  .refine((v) => new Date(v.startAt).getTime() < new Date(v.endAt).getTime(), {
    message: 'startAt must be before endAt',
    path: ['endAt'],
  });
export type CreateStaffTimeOffRequest = z.infer<typeof CreateStaffTimeOffSchema>;
