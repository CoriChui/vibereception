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
