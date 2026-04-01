import type { MetaContextDto } from './meta-context.dto.js';

/** Parameters for a Meta CAPI CompleteRegistration event. */
export interface RegistrationEventDto extends MetaContextDto {
  email: string;
  userId: string;
  firstName?: string;
  lastName?: string;
  phone?: string;
  country?: string;
  city?: string;
  state?: string;
  zip?: string;
}
