import type { Request } from 'express';

/** Extract the real client IP from the request, with fallbacks for proxy chains. */
export function extractClientIp(req: Request): string | undefined {
  // 1. Express resolves this from X-Forwarded-For when trust proxy is set
  let ip = req.ip;

  // 2. Fallback: read headers directly
  if (!ip) {
    const xff = req.get('x-forwarded-for');
    ip = xff?.split(',')[0]?.trim();
  }
  if (!ip) {
    ip = req.get('x-real-ip');
  }

  // 3. Last resort: socket remote address
  if (!ip) {
    ip = req.socket.remoteAddress;
  }

  if (!ip) return undefined;

  // Strip IPv4-mapped IPv6 prefix (::ffff:1.2.3.4 → 1.2.3.4)
  if (ip.startsWith('::ffff:')) {
    ip = ip.slice(7);
  }

  return ip;
}
