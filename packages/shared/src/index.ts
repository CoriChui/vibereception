export { ApiEnvSchema, WebEnvSchema, RootEnvSchema, EnvSchema } from './schemas/env.js';
export type { ApiEnv, WebEnv, RootEnv, Env, BookingProviderSlug } from './schemas/env.js';

export {
  PaginationMetaSchema,
  ApiResponseSchema,
  ApiErrorItemSchema,
  ApiErrorSchema,
} from './schemas/api.js';
export type { PaginationMeta, ApiResponse, ApiErrorItem, ApiError } from './schemas/api.js';

export { UserRole } from './types/enums.js';

export type { User } from './types/models.js';

export { SubscriptionSchema } from './schemas/subscription.js';
export type { Subscription } from './schemas/subscription.js';

export type { JwtPayload, AuthUser, AuthUserSubscription } from './types/auth.js';

export {
  GoogleAuthRequestSchema,
  AuthUserSchema,
  AuthResponseSchema,
  RegisterRequestSchema,
  LoginRequestSchema,
  ForgotPasswordRequestSchema,
  ResetPasswordRequestSchema,
} from './schemas/auth.js';
export type {
  GoogleAuthRequest,
  AuthResponse,
  RegisterRequest,
  LoginRequest,
  ForgotPasswordRequest,
  ResetPasswordRequest,
} from './schemas/auth.js';

export type { PaymentMethodInfo } from './types/api-contracts.js';

export {
  SalonServiceSchema,
  SalonSchema,
  CreateSalonRequestSchema,
  UpdateSalonRequestSchema,
  CreateSalonServiceRequestSchema,
  UpdateSalonServiceRequestSchema,
} from './schemas/salon.js';
export type {
  SalonService,
  Salon,
  CreateSalonRequest,
  UpdateSalonRequest,
  CreateSalonServiceRequest,
  UpdateSalonServiceRequest,
} from './schemas/salon.js';

export {
  ConversationChannel,
  ConversationStatus,
  ConversationAssignedTo,
  MessageRole,
  MessageSchema,
  ConversationSchema,
  HandoffRequestSchema,
  ManualReplyRequestSchema,
  ResolveHandoffRequestSchema,
} from './schemas/conversation.js';
export type {
  Conversation,
  Message,
  HandoffRequest,
  ManualReplyRequest,
  ResolveHandoffRequest,
} from './schemas/conversation.js';

export { InstagramConnectionSchema } from './schemas/instagram.js';
export type { InstagramConnection } from './schemas/instagram.js';

export {
  StaffAssignmentPolicySchema,
  StaffMemberSchema,
  StaffServiceAssignmentSchema,
  CreateStaffMemberSchema,
  UpdateStaffMemberSchema,
  AssignServicesSchema,
  StaffMemberRefSchema,
  StaffAvailabilitySchema,
  CreateStaffAvailabilitySchema,
  ReplaceStaffAvailabilitySchema,
  StaffTimeOffSchema,
  CreateStaffTimeOffSchema,
} from './schemas/staff.js';
export type {
  StaffAssignmentPolicy,
  StaffMember,
  StaffServiceAssignment,
  CreateStaffMemberRequest,
  UpdateStaffMemberRequest,
  AssignServicesRequest,
  StaffMemberRef,
  StaffAvailability,
  CreateStaffAvailabilityRequest,
  ReplaceStaffAvailabilityRequest,
  StaffTimeOff,
  CreateStaffTimeOffRequest,
} from './schemas/staff.js';

export {
  BookingProviderSchema,
  BookingCapabilitiesSchema,
  BookingConnectionStatusSchema,
  BookingConnectionSchema,
  BookingStatusSchema,
  BookingCreatedViaSchema,
  BookingSchema,
  CustomerSchema,
  CustomerBookingSummarySchema,
  CustomerConversationSummarySchema,
  CustomerStatsSchema,
  CustomerDetailSchema,
  UpdateCustomerRequestSchema,
  ImportJobSourceSchema,
  ImportJobStatusSchema,
  ImportJobSchema,
  CustomIntegrationRequestStatusSchema,
  CustomIntegrationRequestSchema,
} from './schemas/booking.js';
export type {
  BookingProvider,
  BookingCapabilities,
  BookingConnectionStatus,
  BookingConnection,
  BookingStatus,
  BookingCreatedVia,
  Booking,
  Customer,
  CustomerBookingSummary,
  CustomerConversationSummary,
  CustomerStats,
  CustomerDetail,
  UpdateCustomerRequest,
  ImportJobSource,
  ImportJobStatus,
  ImportJob,
  CustomIntegrationRequestStatus,
  CustomIntegrationRequest,
} from './schemas/booking.js';

export { LeadStatus, LeadLostReason, LeadSchema, UpdateLeadRequestSchema } from './schemas/lead.js';
export type { Lead, UpdateLeadRequest } from './schemas/lead.js';

export { OnboardingStateSchema, UpdateOnboardingStateSchema } from './schemas/onboarding.js';
export type { OnboardingState, UpdateOnboardingState } from './schemas/onboarding.js';

export { ErrorCodes } from './errors/codes.js';

export const SHARED_VERSION = '1.0.0' as const;
