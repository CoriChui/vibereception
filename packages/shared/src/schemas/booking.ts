import { z } from 'zod';

/*
 * Booking domain schemas — feature 11-booking-foundation.
 *
 * The booking layer is multi-provider: one salon picks one active provider
 * (Calendly, Google Calendar, Square, Apple CalDAV, or our Built-in scheduler),
 * and the AI conversation engine dispatches through a unified BookingService
 * that hides the adapter details.
 */

// ── Provider enum ──────────────────────────────────────────────────────

export const BookingProviderSchema = z.enum([
  'CALENDLY',
  'GOOGLE_CALENDAR',
  'SQUARE',
  'APPLE_CALENDAR',
  'BUILT_IN',
]);
export type BookingProvider = z.infer<typeof BookingProviderSchema>;

// ── Capability flags — which features an adapter exposes ──────────────

export const BookingCapabilitiesSchema = z.object({
  canCheckAvailability: z.boolean(),
  canCreateBooking: z.boolean(),
  canGenerateLink: z.boolean(),
  canCancel: z.boolean(),
  canReschedule: z.boolean(),
  supportsServices: z.boolean(),
  supportsStaff: z.boolean(),
  supportsWebhooks: z.boolean(),
});
export type BookingCapabilities = z.infer<typeof BookingCapabilitiesSchema>;

// ── Connection record (one per salon, encrypted tokens stored at rest) ─

export const BookingConnectionStatusSchema = z.enum(['ACTIVE', 'EXPIRED', 'REVOKED']);
export type BookingConnectionStatus = z.infer<typeof BookingConnectionStatusSchema>;

export const BookingConnectionSchema = z.object({
  id: z.string().uuid(),
  salonId: z.string().uuid(),
  provider: BookingProviderSchema,
  status: BookingConnectionStatusSchema,
  externalAccountId: z.string().nullable(),
  externalDisplayName: z.string().nullable(),
  tokenExpiresAt: z.string().nullable(),
  // Provider-specific opaque settings (e.g. selected Google calendar id,
  // selected Square location id, Fresha public booking URL for hand-off)
  config: z.record(z.string(), z.unknown()).nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type BookingConnection = z.infer<typeof BookingConnectionSchema>;

// ── Booking (normalized across providers, local source of truth) ──────

export const BookingStatusSchema = z.enum([
  'PENDING',
  'CONFIRMED',
  'CANCELLED',
  'COMPLETED',
  'NO_SHOW',
]);
export type BookingStatus = z.infer<typeof BookingStatusSchema>;

export const BookingCreatedViaSchema = z.enum(['AI_BOT', 'MANUAL', 'PROVIDER_SYNC', 'IMPORTED']);
export type BookingCreatedVia = z.infer<typeof BookingCreatedViaSchema>;

export const BookingSchema = z.object({
  id: z.string().uuid(),
  salonId: z.string().uuid(),
  customerId: z.string().uuid().nullable(),
  provider: BookingProviderSchema.nullable(),
  externalBookingId: z.string().nullable(),
  serviceId: z.string().uuid().nullable(),
  serviceName: z.string(),
  durationMinutes: z.number().int().positive(),
  startTime: z.string(),
  endTime: z.string(),
  status: BookingStatusSchema,
  createdVia: BookingCreatedViaSchema,
  notes: z.string().nullable(),
  conversationId: z.string().uuid().nullable(),
  // Playground-created bookings carry isSandbox=true and render with a
  // SANDBOX badge in the calendar. They do NOT participate in slot
  // availability checks (see BuiltInBookingProvider.listAvailability).
  isSandbox: z.boolean().default(false),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Booking = z.infer<typeof BookingSchema>;

// ── Customer (deduplicated across all ingestion sources) ──────────────

export const CustomerSchema = z.object({
  id: z.string().uuid(),
  salonId: z.string().uuid(),
  name: z.string().nullable(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  instagramId: z.string().nullable(),
  provider: BookingProviderSchema.nullable(),
  externalId: z.string().nullable(),
  // Fuzzy dedup key: lower(name) + last-4 phone + domain(email)
  dedupeKey: z.string().nullable(),
  // Rich attributes for the future customer-analysis feature (REQ-039..046)
  attributes: z.record(z.string(), z.unknown()).nullable(),
  // Playground-created customers carry isSandbox=true. They appear in the
  // customers list alongside real customers but render with a SANDBOX badge.
  // Dedup between sandbox and real customers stays scoped so the two
  // universes never merge into a hybrid row.
  isSandbox: z.boolean().default(false),
  firstSeenAt: z.string(),
  lastSeenAt: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Customer = z.infer<typeof CustomerSchema>;

// ── Customer detail — the /api/customers/:id payload ──────────────────
//
// Shape returned by CustomersController.get: the full customer row plus
// a denormalized list of their bookings, any conversations they've had
// across Instagram / future channels, and a rolled-up stats object used
// by the dashboard segmentation logic (NEW / REGULAR / VIP / DORMANT).

export const CustomerBookingSummarySchema = z.object({
  id: z.string().uuid(),
  serviceName: z.string(),
  durationMinutes: z.number().int().positive(),
  startTime: z.string(),
  endTime: z.string(),
  status: BookingStatusSchema,
  provider: BookingProviderSchema.nullable(),
  createdVia: BookingCreatedViaSchema,
  staffMemberId: z.string().uuid().nullable(),
  staffMemberName: z.string().nullable(),
  priceCents: z.number().int().nonnegative().nullable(),
  isSandbox: z.boolean(),
});
export type CustomerBookingSummary = z.infer<typeof CustomerBookingSummarySchema>;

export const CustomerConversationSummarySchema = z.object({
  id: z.string().uuid(),
  channel: z.string(),
  status: z.string(),
  assignedTo: z.string(),
  lastContactAt: z.string(),
  messageCount: z.number().int().nonnegative(),
  lastMessageSnippet: z.string().nullable(),
  isSandbox: z.boolean(),
});
export type CustomerConversationSummary = z.infer<typeof CustomerConversationSummarySchema>;

export const CustomerStatsSchema = z.object({
  lifetimeBookingCount: z.number().int().nonnegative(),
  lifetimeValueCents: z.number().int().nonnegative(),
  firstSeenAt: z.string(),
  lastSeenAt: z.string(),
  upcomingCount: z.number().int().nonnegative(),
  cancelledCount: z.number().int().nonnegative(),
  noShowCount: z.number().int().nonnegative(),
});
export type CustomerStats = z.infer<typeof CustomerStatsSchema>;

export const CustomerDetailSchema = z.object({
  customer: CustomerSchema,
  bookings: z.array(CustomerBookingSummarySchema),
  conversations: z.array(CustomerConversationSummarySchema),
  stats: CustomerStatsSchema,
});
export type CustomerDetail = z.infer<typeof CustomerDetailSchema>;

export const UpdateCustomerRequestSchema = z.object({
  // Dashboard-edited subset of Customer.attributes. Both fields optional;
  // absence = don't touch. Server merges into the existing JSON blob so
  // other attribute keys (dedupe breadcrumbs) survive.
  notes: z.string().nullable().optional(),
  tags: z.array(z.string().min(1).max(32)).max(20).optional(),
});
export type UpdateCustomerRequest = z.infer<typeof UpdateCustomerRequestSchema>;

// ── Import job — background job for historical imports ────────────────

export const ImportJobSourceSchema = z.enum([
  'CALENDLY_API',
  'GOOGLE_CALENDAR_API',
  'SQUARE_API',
  'APPLE_CALDAV',
  'SMART_IMPORT_CSV',
  'SMART_IMPORT_XLSX',
  'SMART_IMPORT_PDF',
  'SMART_IMPORT_IMAGE',
  'SMART_IMPORT_PASTE',
]);
export type ImportJobSource = z.infer<typeof ImportJobSourceSchema>;

export const ImportJobStatusSchema = z.enum([
  'PENDING',
  'RUNNING',
  'AWAITING_PREVIEW',
  'COMPLETED',
  'FAILED',
  'CANCELLED',
]);
export type ImportJobStatus = z.infer<typeof ImportJobStatusSchema>;

export const ImportJobSchema = z.object({
  id: z.string().uuid(),
  salonId: z.string().uuid(),
  source: ImportJobSourceSchema,
  status: ImportJobStatusSchema,
  totalRecords: z.number().int().nonnegative(),
  processedRecords: z.number().int().nonnegative(),
  errorMessage: z.string().nullable(),
  createdAt: z.string(),
  completedAt: z.string().nullable(),
});
export type ImportJob = z.infer<typeof ImportJobSchema>;

// ── Custom integration request (user asked for an unsupported system) ─

export const CustomIntegrationRequestStatusSchema = z.enum([
  'REQUESTED',
  'IN_PROGRESS',
  'FULFILLED',
  'DECLINED',
]);
export type CustomIntegrationRequestStatus = z.infer<typeof CustomIntegrationRequestStatusSchema>;

export const CustomIntegrationRequestSchema = z.object({
  id: z.string().uuid(),
  salonId: z.string().uuid(),
  requestedSystem: z.string(),
  status: CustomIntegrationRequestStatusSchema,
  notes: z.string().nullable(),
  createdAt: z.string(),
});
export type CustomIntegrationRequest = z.infer<typeof CustomIntegrationRequestSchema>;
