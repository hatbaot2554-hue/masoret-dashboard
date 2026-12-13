import { safeEqual, signDashboardPayload } from './security';

// הזהות יכולה להיות מייל או מספר טלפון. מנרמלים לפי הסוג.
function normalizeIdentity(value: string): string {
  const raw = String(value || '').trim();
  return raw.includes('@') ? raw.toLowerCase() : raw.replace(/\D/g, '');
}

export function customerSession(request: Request, identity: string): boolean {
  try {
    const [payload, signature] = (request.headers.get('x-customer-token') || '').split('.');
    if (!payload || !signature || !safeEqual(signature, signDashboardPayload(payload))) return false;
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    const wanted = normalizeIdentity(identity);
    return data.purpose === 'customer' && normalizeIdentity(data.identifier) === wanted && Boolean(wanted) && data.exp > Date.now();
  } catch { return false; }
}
