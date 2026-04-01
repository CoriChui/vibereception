/** Client-side Meta tracking context extracted from the HTTP request and request body. */
export interface MetaContextDto {
  fbp?: string;
  fbc?: string;
  clientIp?: string;
  userAgent?: string;
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_term?: string;
  utm_content?: string;
  eventSourceUrl?: string;
  gaClientId?: string;
  gaSessionId?: string;
  gclid?: string;
  metaEventId?: string;
}
