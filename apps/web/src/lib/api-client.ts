import type {
  ApiError,
  AuthResponse,
  AuthUser,
  PaymentMethodInfo,
  Salon,
  SalonService,
  CreateSalonRequest,
  UpdateSalonRequest,
  CreateSalonServiceRequest,
  UpdateSalonServiceRequest,
  InstagramConnection,
  Conversation,
  ManualReplyRequest,
  Lead,
  UpdateLeadRequest,
  CustomerDetail,
  UpdateCustomerRequest,
} from '@receptionist/shared';

export type { PaymentMethodInfo };

import { getMetaCookies } from './meta-cookies.js';
import { getUtmParams } from './utm.js';
import { getCurrentLocale } from './i18n';

// Default to a relative path so requests go through whatever host serves the SPA.
// In dev with Vite, /api is proxied to the API server (see vite.config.ts).
// In production, the same-origin assumption holds because the API is served on the same domain.
const BASE_URL = import.meta.env.VITE_API_URL || '/api';

interface ApiClientOptions extends Omit<RequestInit, 'body'> {
  body?: unknown;
}

export class ApiClientError extends Error {
  constructor(
    public readonly status: number,
    public readonly apiError: ApiError,
  ) {
    const firstMessage = apiError.errors?.[0]?.message ?? 'Unknown error';
    super(firstMessage);
    this.name = 'ApiClientError';
  }
}

/** Typed fetch wrapper for the API. */
export async function apiClient<T>(path: string, options: ApiClientOptions = {}): Promise<T> {
  const { body, headers: customHeaders, ...rest } = options;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Accept-Language': getCurrentLocale(),
    ...(customHeaders as Record<string, string>),
  };

  const response = await fetch(`${BASE_URL}${path}`, {
    ...rest,
    credentials: 'include',
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  if (!response.ok) {
    let errorBody: ApiError;
    try {
      errorBody = (await response.json()) as ApiError;
    } catch {
      errorBody = {
        errors: [{ code: 'UNKNOWN', message: response.statusText || 'Request failed' }],
      };
    }
    throw new ApiClientError(response.status, errorBody);
  }

  const json = (await response.json()) as { data: T; meta?: ResponseMeta };
  return json.data;
}

export interface PaginationMeta {
  total: number;
  offset: number;
  limit: number;
}

interface ResponseMeta {
  pagination?: PaginationMeta;
}

export interface PaginatedResponse<T> {
  data: T;
  pagination: PaginationMeta;
}

/** Like apiClient but also returns pagination meta. */
export async function apiClientPaginated<T>(
  path: string,
  options: ApiClientOptions = {},
): Promise<PaginatedResponse<T>> {
  const { body, headers: customHeaders, ...rest } = options;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Accept-Language': getCurrentLocale(),
    ...(customHeaders as Record<string, string>),
  };

  const response = await fetch(`${BASE_URL}${path}`, {
    ...rest,
    credentials: 'include',
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  if (!response.ok) {
    let errorBody: ApiError;
    try {
      errorBody = (await response.json()) as ApiError;
    } catch {
      errorBody = {
        errors: [{ code: 'UNKNOWN', message: response.statusText || 'Request failed' }],
      };
    }
    throw new ApiClientError(response.status, errorBody);
  }

  const json = (await response.json()) as { data: T; meta?: ResponseMeta };
  return {
    data: json.data,
    pagination: json.meta?.pagination ?? { total: 0, offset: 0, limit: 0 },
  };
}

// ── Insights ──────────────────────────────────────────────────────

export interface InsightsData {
  period: { start: string; end: string };
  bookings: {
    total: number;
    previousTotal: number;
    byCreatedVia: {
      AI_BOT: number;
      MANUAL: number;
      PROVIDER_SYNC: number;
      IMPORTED: number;
    };
    byDayOfWeek: {
      monday: number;
      tuesday: number;
      wednesday: number;
      thursday: number;
      friday: number;
      saturday: number;
      sunday: number;
    };
    topServices: Array<{ name: string; count: number }>;
  };
  conversations: {
    total: number;
    handoffs: number;
  };
}

export interface HomeSummaryData {
  today: {
    dms: number;
    aiReplies: number;
    bookings: number;
    needsAttention: number;
  };
  thisWeek: {
    conversations: number;
    bookings: number;
    bookingsLastWeek: number;
    handoffs: number;
  };
  needsYou: Array<{
    messageId: string;
    conversationId: string;
    externalUserName: string | null;
    reviewReason: string | null;
    createdAt: string;
  }>;
}

export type RecommendationKind =
  | 'token_expiring'
  | 'ai_handle_rate_high'
  | 'handoff_rate_high'
  | 'bookings_trending_up'
  | 'bookings_trending_down';

export interface Recommendation {
  kind: RecommendationKind;
  severity: 'info' | 'warning';
  title: string;
  body: string;
  action?: { label: string; href: string };
}

export interface RecommendationsData {
  recommendations: Recommendation[];
}

export const insightsApi = {
  get(): Promise<InsightsData> {
    return apiClient<InsightsData>('/salon/insights');
  },
  getHomeSummary(): Promise<HomeSummaryData> {
    return apiClient<HomeSummaryData>('/salon/insights/home-summary');
  },
  getRecommendations(): Promise<RecommendationsData> {
    return apiClient<RecommendationsData>('/salon/insights/recommendations');
  },
};

export const authApi = {
  register(
    email: string,
    password: string,
    name?: string,
    metaEventId?: string,
  ): Promise<AuthResponse> {
    return apiClient<AuthResponse>('/auth/register', {
      method: 'POST',
      body: {
        email,
        password,
        name,
        metaEventId,
        ...getMetaCookies(),
        ...getUtmParams(),
        eventSourceUrl: window.location.href,
      },
    });
  },

  login(email: string, password: string, metaEventId?: string): Promise<AuthResponse> {
    return apiClient<AuthResponse>('/auth/login', {
      method: 'POST',
      body: {
        email,
        password,
        metaEventId,
        ...getMetaCookies(),
        ...getUtmParams(),
        eventSourceUrl: window.location.href,
      },
    });
  },

  loginWithGoogle(idToken: string, metaEventId?: string): Promise<AuthResponse> {
    return apiClient<AuthResponse>('/auth/google', {
      method: 'POST',
      body: {
        idToken,
        metaEventId,
        ...getMetaCookies(),
        ...getUtmParams(),
        eventSourceUrl: window.location.href,
      },
    });
  },

  /** Fetch the Instagram OAuth sign-in URL. The browser should redirect to it. */
  getInstagramSignInUrl(): Promise<{ url: string }> {
    return apiClient<{ url: string }>('/auth/instagram/url');
  },

  getMe(): Promise<AuthUser> {
    return apiClient<AuthUser>('/auth/me');
  },

  async logout(): Promise<void> {
    await apiClient<null>('/auth/logout', { method: 'POST' });
  },

  forgotPassword(email: string): Promise<null> {
    return apiClient<null>('/auth/forgot-password', {
      method: 'POST',
      body: { email },
    });
  },

  resetPassword(token: string, password: string): Promise<null> {
    return apiClient<null>('/auth/reset-password', {
      method: 'POST',
      body: { token, password },
    });
  },

  updateLocale(locale: string): Promise<{ locale: string }> {
    return apiClient<{ locale: string }>('/auth/locale', {
      method: 'PATCH',
      body: { locale },
    });
  },
};

// NOTE: The backend SalonController uses singular `/salon` (no /me, no salonId in path)
// because the salon is implicit from the JWT. We keep the frontend method signatures
// stable so callers don't need to change — the salonId/id args are accepted but ignored.
export const salonApi = {
  getSalon(): Promise<Salon> {
    return apiClient<Salon>('/salon');
  },

  createSalon(body: CreateSalonRequest): Promise<Salon> {
    return apiClient<Salon>('/salon', { method: 'POST', body });
  },

  // The `id` arg is ignored — the backend identifies the salon from the JWT.
  // Kept in the signature for forward-compatibility if we ever add multi-salon support.
  updateSalon(_id: string, body: UpdateSalonRequest): Promise<Salon> {
    return apiClient<Salon>('/salon', { method: 'PATCH', body });
  },

  // Services are returned by getSalon() under the `services` field; this helper
  // extracts them for backward compatibility with callers expecting a list.
  async getSalonServices(_salonId: string): Promise<SalonService[]> {
    const salon = (await apiClient<Salon & { services?: SalonService[] }>('/salon')) ?? null;
    return salon?.services ?? [];
  },

  createSalonService(_salonId: string, body: CreateSalonServiceRequest): Promise<SalonService> {
    return apiClient<SalonService>('/salon/services', { method: 'POST', body });
  },

  updateSalonService(
    _salonId: string,
    serviceId: string,
    body: UpdateSalonServiceRequest,
  ): Promise<SalonService> {
    return apiClient<SalonService>(`/salon/services/${serviceId}`, {
      method: 'PATCH',
      body,
    });
  },

  deleteSalonService(_salonId: string, serviceId: string): Promise<void> {
    return apiClient<void>(`/salon/services/${serviceId}`, { method: 'DELETE' });
  },

  deleteSalon(): Promise<{ deleted: boolean }> {
    return apiClient<{ deleted: boolean }>('/salon', { method: 'DELETE' });
  },

  /**
   * Batch-import services after the user confirms the "Import from
   * <provider>" dialog. Idempotent on the backend side: re-running the
   * import upserts on (salonId, provider, externalServiceId).
   */
  batchImportServices(body: {
    provider: string;
    services: Array<{
      name: string;
      description?: string;
      price: string;
      durationMinutes: number;
      externalServiceId: string;
    }>;
  }): Promise<{ imported: number; services: SalonService[] }> {
    return apiClient<{ imported: number; services: SalonService[] }>(
      '/salon/services/batch-import',
      { method: 'POST', body },
    );
  },
};

export interface ExtractedSalonProfile {
  name: string;
  description: string | null;
  phone: string | null;
  address: string | null;
  tone: string | null;
  services: Array<{
    name: string;
    price: string | null;
    durationMinutes: number | null;
    description: string | null;
  }>;
  businessHours: Record<string, unknown> | null;
  instagramBio: string | null;
  followerCount: number | null;
  profilePictureUrl: string | null;
}

export const instagramApi = {
  getInstagramAuthUrl(salonId: string): Promise<{ url: string }> {
    return apiClient<{ url: string }>(`/instagram/auth-url?salonId=${salonId}`);
  },

  getInstagramStatus(salonId: string): Promise<InstagramConnection | null> {
    return apiClient<InstagramConnection | null>(`/instagram/status?salonId=${salonId}`);
  },

  disconnectInstagram(salonId: string): Promise<void> {
    return apiClient<void>(`/instagram/disconnect`, { method: 'POST', body: { salonId } });
  },

  extractProfile(): Promise<ExtractedSalonProfile> {
    return apiClient<ExtractedSalonProfile>('/instagram/extract-profile', { method: 'POST' });
  },
};

export const conversationApi = {
  list(
    salonId: string,
    params?: {
      status?: string;
      assignedTo?: 'AI' | 'HUMAN';
      search?: string;
      limit?: number;
      offset?: number;
    },
  ): Promise<PaginatedResponse<Conversation[]>> {
    const query = new URLSearchParams();
    if (params?.status) query.set('status', params.status);
    if (params?.assignedTo) query.set('assignedTo', params.assignedTo);
    if (params?.search) query.set('search', params.search);
    if (params?.limit !== undefined) query.set('limit', String(params.limit));
    if (params?.offset !== undefined) query.set('offset', String(params.offset));
    const qs = query.toString();
    return apiClientPaginated<Conversation[]>(
      `/salons/${salonId}/conversations${qs ? `?${qs}` : ''}`,
    );
  },

  getById(salonId: string, conversationId: string): Promise<Conversation> {
    return apiClient<Conversation>(`/salons/${salonId}/conversations/${conversationId}`);
  },

  takeOver(
    salonId: string,
    conversationId: string,
  ): Promise<{ id: string; assignedTo: 'AI' | 'HUMAN' }> {
    return apiClient<{ id: string; assignedTo: 'AI' | 'HUMAN' }>(
      `/salons/${salonId}/conversations/${conversationId}/take-over`,
      { method: 'POST' },
    );
  },

  handBackToAi(
    salonId: string,
    conversationId: string,
  ): Promise<{ id: string; assignedTo: 'AI' | 'HUMAN' }> {
    return apiClient<{ id: string; assignedTo: 'AI' | 'HUMAN' }>(
      `/salons/${salonId}/conversations/${conversationId}/hand-back-to-ai`,
      { method: 'POST' },
    );
  },

  close(
    salonId: string,
    conversationId: string,
  ): Promise<{ id: string; status: 'ACTIVE' | 'CLOSED' }> {
    return apiClient<{ id: string; status: 'ACTIVE' | 'CLOSED' }>(
      `/salons/${salonId}/conversations/${conversationId}/close`,
      { method: 'POST' },
    );
  },

  resolveReview(
    salonId: string,
    conversationId: string,
    messageId: string,
  ): Promise<{ resolved: true }> {
    return apiClient<{ resolved: true }>(
      `/salons/${salonId}/conversations/${conversationId}/messages/${messageId}/resolve-review`,
      { method: 'POST' },
    );
  },

  sendReply(
    salonId: string,
    conversationId: string,
    data: ManualReplyRequest,
  ): Promise<Conversation> {
    return apiClient<Conversation>(`/salons/${salonId}/conversations/${conversationId}/reply`, {
      method: 'POST',
      body: data,
    });
  },
};

export const leadApi = {
  list(
    salonId: string,
    params?: { status?: string; search?: string; limit?: number; offset?: number },
  ): Promise<PaginatedResponse<Lead[]>> {
    const query = new URLSearchParams();
    if (params?.status) query.set('status', params.status);
    if (params?.search) query.set('search', params.search);
    if (params?.limit !== undefined) query.set('limit', String(params.limit));
    if (params?.offset !== undefined) query.set('offset', String(params.offset));
    const qs = query.toString();
    return apiClientPaginated<Lead[]>(`/salons/${salonId}/leads${qs ? `?${qs}` : ''}`);
  },

  getById(salonId: string, leadId: string): Promise<Lead> {
    return apiClient<Lead>(`/salons/${salonId}/leads/${leadId}`);
  },

  updateStatus(salonId: string, leadId: string, data: UpdateLeadRequest): Promise<Lead> {
    return apiClient<Lead>(`/salons/${salonId}/leads/${leadId}`, {
      method: 'PATCH',
      body: data,
    });
  },
};

// ── Booking ────────────────────────────────────────────────────────

export interface BookingProviderStatus {
  activeProvider: string;
  connection: {
    id: string;
    provider: string;
    status: string;
    externalAccountId: string | null;
    externalDisplayName: string | null;
    tokenExpiresAt: string | null;
    createdAt: string;
    updatedAt: string;
  } | null;
  capabilities: {
    provider: string;
    tier: 'link' | 'api' | 'manual';
    canCheckAvailability: boolean;
    canCreateBooking: boolean;
    canGenerateLink: boolean;
    canCancel: boolean;
    canReschedule: boolean;
    supportsServices: boolean;
    supportsStaff: boolean;
    supportsWebhooks: boolean;
  } | null;
  registeredProviders: string[];
}

export interface SwitchProviderResult {
  activeProvider: string;
  reactivatedCount: number;
  hasConnection: boolean;
  needsImport: boolean;
}

export type BookingStatus = 'PENDING' | 'CONFIRMED' | 'CANCELLED' | 'COMPLETED' | 'NO_SHOW';

export type BookingCreatedVia = 'AI_BOT' | 'MANUAL' | 'PROVIDER_SYNC' | 'IMPORTED';

export interface BookingRecord {
  id: string;
  externalBookingId: string | null;
  serviceName: string;
  durationMinutes: number;
  startTime: string;
  endTime: string;
  status: BookingStatus;
  customerName: string | null;
  customerPhone: string | null;
  customerEmail: string | null;
  notes: string | null;
  isSandbox: boolean;
  /** Provenance — which booking provider the row originated from (null for
   *  manually-created or Built-in bookings). Used for dashboard filters. */
  provider: string | null;
  /** How this row landed in the Booking table. Used for the tiny AI-dot
   *  indicator next to AI-booked appointments on the calendar. */
  createdVia: BookingCreatedVia;
  /** Provider-managed self-serve reschedule URL (Calendly). */
  rescheduleUrl: string | null;
  /** Provider-managed self-serve cancel URL (Calendly). */
  cancelUrl: string | null;
  /** Assigned staff member, if any. staffMemberName is the snapshot from
   *  assignment time and survives hard-delete of the staff row. */
  staffMemberId: string | null;
  staffMemberName: string | null;
}

export interface ImportableService {
  externalId: string;
  name: string;
  durationMinutes: number;
  priceCents?: number;
  description?: string;
}

export interface ImportableServicesResponse {
  provider: string;
  supportsImport: boolean;
  services: ImportableService[];
}

export interface EnabledProviderInfo {
  slug: 'CALENDLY' | 'GOOGLE_CALENDAR' | 'SQUARE' | 'APPLE_CALENDAR' | 'BUILT_IN';
  displayName: string;
  tier: 'link' | 'api' | 'manual';
  capabilities: {
    canCheckAvailability: boolean;
    canCreateBooking: boolean;
    canGenerateLink: boolean;
    canCancel: boolean;
    canReschedule: boolean;
  };
}

export type HistoryWindow = 30 | 90 | 180 | 'all';

export const bookingApi = {
  listEnabledProviders(): Promise<{ providers: EnabledProviderInfo[] }> {
    return apiClient<{ providers: EnabledProviderInfo[] }>('/booking/providers');
  },
  getStatus(): Promise<BookingProviderStatus> {
    return apiClient<BookingProviderStatus>('/booking/status');
  },
  switchProvider(provider: string): Promise<SwitchProviderResult> {
    return apiClient<SwitchProviderResult>('/booking/switch', {
      method: 'POST',
      body: { provider },
    });
  },
  disconnect(): Promise<{ disconnected: boolean }> {
    return apiClient<{ disconnected: boolean }>('/booking/disconnect', { method: 'POST' });
  },
  /**
   * Fetch the active provider's importable service catalog (Calendly
   * event types, Square catalog items). Returns `supportsImport: false`
   * for providers without a catalog (Google, Apple, Fresha, Built-in).
   */
  getImportableServices(): Promise<ImportableServicesResponse> {
    return apiClient<ImportableServicesResponse>('/booking/services/importable');
  },
  createBooking(data: {
    serviceName: string;
    startTime: string;
    durationMinutes: number;
    customerName?: string;
    customerPhone?: string;
    customerEmail?: string;
    notes?: string;
    staffMemberId?: string | null;
  }): Promise<unknown> {
    return apiClient('/booking', { method: 'POST', body: data });
  },
  refreshBookings(window?: HistoryWindow): Promise<{ imported: number }> {
    const body =
      window === undefined ? undefined : { historyWindowDays: window === 'all' ? null : window };
    return apiClient<{ imported: number }>('/booking/refresh', { method: 'POST', body });
  },
  updateBookingStatus(
    bookingId: string,
    status: 'COMPLETED' | 'NO_SHOW',
  ): Promise<{ status: string }> {
    return apiClient<{ status: string }>(`/booking/${bookingId}/status`, {
      method: 'PATCH',
      body: { status },
    });
  },
  cancelBooking(bookingId: string): Promise<{ cancelled: boolean }> {
    return apiClient<{ cancelled: boolean }>(`/booking/${bookingId}/cancel`, { method: 'PATCH' });
  },
  rescheduleBooking(
    bookingId: string,
    newStartTime: string,
    staffMemberId?: string | null,
  ): Promise<{ rescheduled: boolean }> {
    return apiClient<{ rescheduled: boolean }>(`/booking/${bookingId}/reschedule`, {
      method: 'PATCH',
      body: { newStartTime, ...(staffMemberId !== undefined && { staffMemberId }) },
    });
  },
  listBookings(start: string, end: string): Promise<{ bookings: BookingRecord[] }> {
    const params = new URLSearchParams({ start, end });
    return apiClient<{ bookings: BookingRecord[] }>(`/booking/bookings?${params.toString()}`);
  },
  /**
   * Fetch bookings linked to a specific conversation.
   *
   * The backend doesn't yet accept a `conversationId` filter on the
   * bookings endpoint and the `BookingRecord` shape doesn't expose
   * `conversationId` today, so this helper pulls a wide ±365-day
   * window of bookings and filters client-side by matching the
   * customer's identifying fields (name / phone / email) to the
   * conversation's external user. Imperfect for duplicate names but a
   * reasonable MVP until the backend surfaces conversationId on the
   * BookingRecord shape.
   */
  async listByConversation(opts: {
    externalUserName?: string | null;
    externalUserId?: string | null;
  }): Promise<BookingRecord[]> {
    const now = new Date();
    const start = new Date(now.getTime() - 365 * 24 * 60 * 60 * 1000).toISOString();
    const end = new Date(now.getTime() + 365 * 24 * 60 * 60 * 1000).toISOString();
    const { bookings } = await this.listBookings(start, end);
    const needle = (opts.externalUserName ?? '').trim().toLowerCase();
    const idNeedle = (opts.externalUserId ?? '').trim().toLowerCase();
    if (!needle && !idNeedle) return [];
    return bookings.filter((b) => {
      const name = (b.customerName ?? '').trim().toLowerCase();
      const phone = (b.customerPhone ?? '').trim().toLowerCase();
      const email = (b.customerEmail ?? '').trim().toLowerCase();
      if (needle && name && name === needle) return true;
      if (idNeedle && (phone === idNeedle || email === idNeedle)) return true;
      return false;
    });
  },
  getAuthUrl(provider: string): Promise<{ url: string }> {
    return apiClient<{ url: string }>(`/booking/auth-url/${provider}`);
  },
  connectApple(appleId: string, appSpecificPassword: string): Promise<{ connected: boolean }> {
    return apiClient<{ connected: boolean }>('/booking/apple/connect', {
      method: 'POST',
      body: { appleId, appSpecificPassword },
    });
  },
  // History
  getHistory(params: {
    status?: string[];
    search?: string;
    provider?: string;
    from?: string;
    to?: string;
    sort?: 'asc' | 'desc';
    limit?: number;
    cursor?: string;
    sandbox?: boolean;
    staffMemberId?: string;
  }): Promise<{ bookings: BookingRecord[]; total: number; nextCursor: string | null }> {
    const query = new URLSearchParams();
    if (params.status?.length) query.set('status', params.status.join(','));
    if (params.search) query.set('search', params.search);
    if (params.provider) query.set('provider', params.provider);
    if (params.from) query.set('from', params.from);
    if (params.to) query.set('to', params.to);
    if (params.sort) query.set('sort', params.sort);
    if (params.limit) query.set('limit', String(params.limit));
    if (params.cursor) query.set('cursor', params.cursor);
    if (params.sandbox) query.set('sandbox', 'true');
    if (params.staffMemberId) query.set('staffMemberId', params.staffMemberId);
    return apiClient<{ bookings: BookingRecord[]; total: number; nextCursor: string | null }>(
      `/booking/history?${query.toString()}`,
    );
  },

  async exportHistory(params: {
    status?: string[];
    search?: string;
    provider?: string;
    from?: string;
    to?: string;
    sort?: 'asc' | 'desc';
    sandbox?: boolean;
    staffMemberId?: string;
  }): Promise<void> {
    const query = new URLSearchParams();
    if (params.status?.length) query.set('status', params.status.join(','));
    if (params.search) query.set('search', params.search);
    if (params.provider) query.set('provider', params.provider);
    if (params.from) query.set('from', params.from);
    if (params.to) query.set('to', params.to);
    if (params.sort) query.set('sort', params.sort);
    if (params.sandbox) query.set('sandbox', 'true');
    if (params.staffMemberId) query.set('staffMemberId', params.staffMemberId);
    const BASE_URL = import.meta.env.VITE_API_URL || '/api';
    const res = await fetch(`${BASE_URL}/booking/history/export?${query.toString()}`, {
      credentials: 'include',
    });
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'bookings.csv';
    a.click();
    URL.revokeObjectURL(url);
  },

  // Smart Import
  smartImportUpload(input: {
    source: 'SMART_IMPORT_CSV' | 'SMART_IMPORT_PASTE';
    rawText: string;
  }): Promise<{ jobId: string; status: string }> {
    return apiClient<{ jobId: string; status: string }>('/booking/import/upload', {
      method: 'POST',
      body: input,
    });
  },
  /**
   * Multipart upload for PDF + image Smart Import sources. The backend
   * dispatches on MIME type — we just attach the file and let the server
   * figure out SMART_IMPORT_PDF vs SMART_IMPORT_IMAGE.
   */
  async smartImportUploadFile(file: File): Promise<{ jobId: string; status: string }> {
    const BASE_URL = import.meta.env.VITE_API_URL || '/api';
    const token = localStorage.getItem('auth_token');
    const form = new FormData();
    form.append('file', file);

    const response = await fetch(`${BASE_URL}/booking/import/upload/file`, {
      method: 'POST',
      credentials: 'include',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: form,
    });
    if (!response.ok) {
      let errorBody: ApiError;
      try {
        errorBody = (await response.json()) as ApiError;
      } catch {
        errorBody = {
          errors: [{ code: 'UNKNOWN', message: response.statusText || 'Upload failed' }],
        };
      }
      throw new ApiClientError(response.status, errorBody);
    }
    const json = (await response.json()) as { data: { jobId: string; status: string } };
    return json.data;
  },
  smartImportJob(jobId: string): Promise<SmartImportJob> {
    return apiClient<SmartImportJob>(`/booking/import/jobs/${jobId}`);
  },
  smartImportCommit(
    jobId: string,
  ): Promise<{ customersCreated: number; bookingsCreated: number; bookingsSkipped: number }> {
    return apiClient<{
      customersCreated: number;
      bookingsCreated: number;
      bookingsSkipped: number;
    }>(`/booking/import/jobs/${jobId}/commit`, {
      method: 'POST',
      body: { consent: true },
    });
  },
};

export interface SmartImportJob {
  id: string;
  source: string;
  status: 'PENDING' | 'RUNNING' | 'AWAITING_PREVIEW' | 'COMPLETED' | 'FAILED' | 'CANCELLED';
  totalRecords: number;
  processedRecords: number;
  errorMessage: string | null;
  createdAt: string;
  completedAt: string | null;
  preview: unknown;
}

// ── Customers ──────────────────────────────────────────────────────

export interface CustomerListItem {
  id: string;
  name: string | null;
  phone: string | null;
  email: string | null;
  instagramId: string | null;
  provider: string | null;
  isSandbox: boolean;
  bookingCount: number;
  firstSeenAt: string;
  lastSeenAt: string;
}

export const customerApi = {
  list(params?: {
    search?: string;
    limit?: number;
    offset?: number;
  }): Promise<PaginatedResponse<CustomerListItem[]>> {
    const query = new URLSearchParams();
    if (params?.search) query.set('search', params.search);
    if (params?.limit !== undefined) query.set('limit', String(params.limit));
    if (params?.offset !== undefined) query.set('offset', String(params.offset));
    const qs = query.toString();
    return apiClientPaginated<CustomerListItem[]>(`/customers${qs ? `?${qs}` : ''}`);
  },

  getById(id: string): Promise<CustomerDetail> {
    return apiClient<CustomerDetail>(`/customers/${id}`);
  },

  update(
    id: string,
    body: UpdateCustomerRequest,
  ): Promise<{ id: string; attributes: Record<string, unknown> | null }> {
    return apiClient<{ id: string; attributes: Record<string, unknown> | null }>(
      `/customers/${id}`,
      { method: 'PATCH', body },
    );
  },
};

// ── Playground ─────────────────────────────────────────────────────

export interface PlaygroundMessage {
  id: string;
  role: 'USER' | 'ASSISTANT' | 'SYSTEM';
  content: string;
  createdAt: string;
}

export interface PlaygroundHistoryResponse {
  conversationId: string | null;
  messages: PlaygroundMessage[];
}

export interface PlaygroundStreamEvent {
  type: 'text_delta' | 'tool_call' | 'done' | 'error';
  text?: string;
  name?: string;
  conversationId?: string;
  assistantMessage?: string | null;
  handedOff?: boolean;
  messages?: PlaygroundMessage[];
  message?: string; // error message
}

export const playgroundApi = {
  /** Load the current sandbox conversation (if any). */
  history(): Promise<PlaygroundHistoryResponse> {
    return apiClient<PlaygroundHistoryResponse>('/playground/history');
  },

  /**
   * Send a test message and receive an SSE stream of events.
   * Returns an async generator that yields PlaygroundStreamEvents.
   */
  async *sendStream(message: string): AsyncGenerator<PlaygroundStreamEvent> {
    const BASE_URL = import.meta.env.VITE_API_URL || '/api';
    const token = localStorage.getItem('auth_token');

    const response = await fetch(`${BASE_URL}/playground/try`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ message }),
    });

    if (!response.ok || !response.body) {
      throw new Error(`Playground request failed: ${response.status}`);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });

        // SSE format: "data: {...}\n\n"
        const lines = buffer.split('\n\n');
        buffer = lines.pop() ?? '';

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data: ')) continue;
          try {
            const event = JSON.parse(trimmed.slice(6)) as PlaygroundStreamEvent;
            yield event;
          } catch {
            // Skip malformed events
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
  },

  /** Clear the sandbox conversation + any sandbox bookings/customers. */
  reset(): Promise<{ reset: boolean }> {
    return apiClient<{ reset: boolean }>('/playground/reset', {
      method: 'DELETE',
    });
  },
};

// ── Onboarding ─────────────────────────────────────────────────────

export interface OnboardingStateDto {
  currentStep: number;
  completedSteps: number[];
  completedAt: string | null;
}

export interface UpdateOnboardingStateDto {
  currentStep?: number;
  completedSteps?: number[];
  completedAt?: string | null;
}

export const onboardingApi = {
  getState(): Promise<OnboardingStateDto> {
    return apiClient<OnboardingStateDto>('/onboarding');
  },
  updateState(patch: UpdateOnboardingStateDto): Promise<OnboardingStateDto> {
    return apiClient<OnboardingStateDto>('/onboarding', {
      method: 'PUT',
      body: patch,
    });
  },
};

export const billingApi = {
  createCheckoutSession(): Promise<{ url: string }> {
    return apiClient<{ url: string }>('/billing/checkout', {
      method: 'POST',
      body: {
        ...getMetaCookies(),
        ...getUtmParams(),
        eventSourceUrl: window.location.href,
      },
    });
  },
  createPortalSession(): Promise<{ url: string }> {
    return apiClient<{ url: string }>('/billing/portal', { method: 'POST' });
  },
  getPaymentMethods(): Promise<PaymentMethodInfo[]> {
    return apiClient<PaymentMethodInfo[]>('/billing/payment-methods');
  },
};

// ── Staff ───────────────────────────────────────────────────────────

export type StaffAssignmentPolicy = 'ASK_CUSTOMER' | 'LEAVE_UNASSIGNED' | 'AUTO_LEAST_BOOKED';

export interface StaffMemberRow {
  id: string;
  salonId: string;
  name: string;
  role: string | null;
  description: string | null;
  instagramHandle: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  serviceAssignments: Array<{
    id: string;
    staffMemberId: string;
    salonServiceId: string;
    salonService: { id: string; name: string };
  }>;
}

export const staffApi = {
  list(isActive?: boolean): Promise<{ staff: StaffMemberRow[] }> {
    const query = isActive === undefined ? '' : `?isActive=${isActive ? 'true' : 'false'}`;
    return apiClient<{ staff: StaffMemberRow[] }>(`/staff${query}`);
  },
  get(id: string): Promise<{ staff: StaffMemberRow }> {
    return apiClient<{ staff: StaffMemberRow }>(`/staff/${id}`);
  },
  create(body: {
    name: string;
    role?: string;
    description?: string;
    instagramHandle?: string;
  }): Promise<{ staff: StaffMemberRow }> {
    return apiClient<{ staff: StaffMemberRow }>('/staff', { method: 'POST', body });
  },
  update(
    id: string,
    body: {
      name?: string;
      role?: string;
      description?: string;
      instagramHandle?: string;
      isActive?: boolean;
    },
  ): Promise<{ staff: StaffMemberRow }> {
    return apiClient<{ staff: StaffMemberRow }>(`/staff/${id}`, { method: 'PATCH', body });
  },
  softDelete(id: string): Promise<{ staff: StaffMemberRow }> {
    return apiClient<{ staff: StaffMemberRow }>(`/staff/${id}`, { method: 'DELETE' });
  },
  assignServices(id: string, serviceIds: string[]): Promise<{ staff: StaffMemberRow }> {
    return apiClient<{ staff: StaffMemberRow }>(`/staff/${id}/services`, {
      method: 'PUT',
      body: { serviceIds },
    });
  },

  // ── Per-staff availability ──────────────────────────────────────────

  getAvailability(id: string): Promise<{ availability: StaffAvailabilityRow[] }> {
    return apiClient<{ availability: StaffAvailabilityRow[] }>(`/staff/${id}/availability`);
  },

  saveAvailability(
    id: string,
    availability: StaffAvailabilityInput[],
  ): Promise<{ availability: StaffAvailabilityRow[] }> {
    return apiClient<{ availability: StaffAvailabilityRow[] }>(`/staff/${id}/availability`, {
      method: 'PUT',
      body: { availability },
    });
  },

  listTimeOff(id: string): Promise<{ timeOff: StaffTimeOffRow[] }> {
    return apiClient<{ timeOff: StaffTimeOffRow[] }>(`/staff/${id}/time-off`);
  },

  createTimeOff(
    id: string,
    body: { startAt: string; endAt: string; reason?: string },
  ): Promise<{ timeOff: StaffTimeOffRow }> {
    return apiClient<{ timeOff: StaffTimeOffRow }>(`/staff/${id}/time-off`, {
      method: 'POST',
      body,
    });
  },

  deleteTimeOff(id: string, timeOffId: string): Promise<{ deleted: boolean }> {
    return apiClient<{ deleted: boolean }>(`/staff/${id}/time-off/${timeOffId}`, {
      method: 'DELETE',
    });
  },
};

export interface StaffAvailabilityRow {
  id: string;
  staffMemberId: string;
  dayOfWeek: number; // 0=Sunday .. 6=Saturday
  open: boolean;
  startTime: string; // HH:MM
  endTime: string; // HH:MM
  createdAt: string;
  updatedAt: string;
}

export interface StaffAvailabilityInput {
  dayOfWeek: number;
  open: boolean;
  startTime: string;
  endTime: string;
}

export interface StaffTimeOffRow {
  id: string;
  staffMemberId: string;
  startAt: string; // ISO
  endAt: string; // ISO
  reason: string | null;
  createdAt: string;
}

// ── Admin ────────────────────────────────────────────────────────────

export interface AdminUserRow {
  id: string;
  name: string | null;
  email: string;
  hasSalon: boolean;
  instagramConnected: boolean;
  instagramHandle: string | null;
  onboardingComplete: boolean;
  onboardingStep: number;
  serviceCount: number;
  subscriptionStatus: string | null;
  role: string;
  createdAt: string;
}

export const adminApi = {
  listUsers(params?: {
    search?: string;
    limit?: number;
    offset?: number;
  }): Promise<PaginatedResponse<AdminUserRow[]>> {
    const query = new URLSearchParams();
    if (params?.search) query.set('search', params.search);
    if (params?.limit !== undefined) query.set('limit', String(params.limit));
    if (params?.offset !== undefined) query.set('offset', String(params.offset));
    const qs = query.toString();
    return apiClientPaginated<AdminUserRow[]>(`/admin/users${qs ? `?${qs}` : ''}`);
  },
};
