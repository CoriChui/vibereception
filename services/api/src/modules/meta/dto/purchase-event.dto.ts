import type { MetaContextDto } from './meta-context.dto.js';

/** Parameters for a Meta CAPI Purchase event. */
export interface PurchaseEventDto extends MetaContextDto {
  email: string;
  userId: string;
  valueCents: number;
  currency: string;
  eventId: string;
  contentName?: string;
  firstName?: string;
  lastName?: string;
  phone?: string;
  country?: string;
  city?: string;
  state?: string;
  zip?: string;
}
