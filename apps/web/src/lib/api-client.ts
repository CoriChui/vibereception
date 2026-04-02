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
  CalendlyConnection,
  Conversation,
  HandoffRequest,
  ManualReplyRequest,
  ResolveHandoffRequest,
  Lead,
  UpdateLeadRequest,
} from '@receptionist/shared';

export type { PaymentMethodInfo };

import { getMetaCookies } from './meta-cookies.js';
import { getUtmParams } from './utm.js';

const BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:3000/api';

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
};

export const salonApi = {
  getSalon(): Promise<Salon> {
    return apiClient<Salon>('/salons/me');
  },

  createSalon(body: CreateSalonRequest): Promise<Salon> {
    return apiClient<Salon>('/salons', { method: 'POST', body });
  },

  updateSalon(id: string, body: UpdateSalonRequest): Promise<Salon> {
    return apiClient<Salon>(`/salons/${id}`, { method: 'PATCH', body });
  },

  getSalonServices(salonId: string): Promise<SalonService[]> {
    return apiClient<SalonService[]>(`/salons/${salonId}/services`);
  },

  createSalonService(salonId: string, body: CreateSalonServiceRequest): Promise<SalonService> {
    return apiClient<SalonService>(`/salons/${salonId}/services`, { method: 'POST', body });
  },

  updateSalonService(
    salonId: string,
    serviceId: string,
    body: UpdateSalonServiceRequest,
  ): Promise<SalonService> {
    return apiClient<SalonService>(`/salons/${salonId}/services/${serviceId}`, {
      method: 'PATCH',
      body,
    });
  },

  deleteSalonService(salonId: string, serviceId: string): Promise<void> {
    return apiClient<void>(`/salons/${salonId}/services/${serviceId}`, { method: 'DELETE' });
  },
};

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
};

export const calendlyApi = {
  getCalendlyAuthUrl(salonId: string): Promise<{ url: string }> {
    return apiClient<{ url: string }>(`/calendly/auth-url?salonId=${salonId}`);
  },

  getCalendlyStatus(salonId: string): Promise<CalendlyConnection | null> {
    return apiClient<CalendlyConnection | null>(`/calendly/status?salonId=${salonId}`);
  },

  disconnectCalendly(salonId: string): Promise<void> {
    return apiClient<void>(`/calendly/disconnect`, { method: 'POST', body: { salonId } });
  },
};

export const conversationApi = {
  list(
    salonId: string,
    params?: { status?: string; limit?: number; offset?: number },
  ): Promise<PaginatedResponse<Conversation[]>> {
    const query = new URLSearchParams();
    if (params?.status) query.set('status', params.status);
    if (params?.limit !== undefined) query.set('limit', String(params.limit));
    if (params?.offset !== undefined) query.set('offset', String(params.offset));
    const qs = query.toString();
    return apiClientPaginated<Conversation[]>(`/salons/${salonId}/conversations${qs ? `?${qs}` : ''}`);
  },

  getById(salonId: string, conversationId: string): Promise<Conversation> {
    return apiClient<Conversation>(`/salons/${salonId}/conversations/${conversationId}`);
  },

  triggerHandoff(salonId: string, conversationId: string, data: HandoffRequest): Promise<Conversation> {
    return apiClient<Conversation>(`/salons/${salonId}/conversations/${conversationId}/handoff`, {
      method: 'POST',
      body: data,
    });
  },

  sendReply(salonId: string, conversationId: string, data: ManualReplyRequest): Promise<Conversation> {
    return apiClient<Conversation>(`/salons/${salonId}/conversations/${conversationId}/reply`, {
      method: 'POST',
      body: data,
    });
  },

  resolve(salonId: string, conversationId: string, data: ResolveHandoffRequest): Promise<Conversation> {
    return apiClient<Conversation>(`/salons/${salonId}/conversations/${conversationId}/resolve`, {
      method: 'POST',
      body: data,
    });
  },
};

export const leadApi = {
  list(
    salonId: string,
    params?: { status?: string; limit?: number; offset?: number },
  ): Promise<PaginatedResponse<Lead[]>> {
    const query = new URLSearchParams();
    if (params?.status) query.set('status', params.status);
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

export const billingApi = {
  createCheckoutSession(priceId: string): Promise<{ url: string }> {
    return apiClient<{ url: string }>('/billing/checkout', {
      method: 'POST',
      body: {
        priceId,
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
