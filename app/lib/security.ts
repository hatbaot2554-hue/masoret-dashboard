import crypto from 'crypto';
import { NextResponse } from 'next/server';
import { createDbPool } from './db';

export function safeEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left || '');
  const rightBuffer = Buffer.from(right || '');
  if (leftBuffer.length !== rightBuffer.length) return false;
  return crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

export function getDashboardAuthSecret(): string {
  const secret = process.env.DASHBOARD_AUTH_SECRET?.trim();
  if (secret) return secret;
  if (process.env.NODE_ENV !== 'production') {
    return 'development-dashboard-secret';
  }
  throw new Error('DASHBOARD_AUTH_SECRET is not configured');
}

export function signDashboardPayload(value: string): string {
  return crypto.createHmac('sha256', getDashboardAuthSecret()).update(value).digest('base64url');
}

export type DashboardPayload = {
  id?: number;
  username?: string;
  role?: string;
  exp?: number;
  purpose?: string;
};

export function readDashboardPayload(request: Request): DashboardPayload | null {
  const header = request.headers.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  const [payload, signature] = token.split('.');
  if (!payload || !signature) return null;
  if (!safeEqual(signature, signDashboardPayload(payload))) return null;

  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as DashboardPayload;
    if (data.purpose === 'customer') return null;
    if (typeof data.exp !== 'number' || data.exp <= Date.now()) return null;
    return data;
  } catch {
    return null;
  }
}

const activeUsers = new Map<number, { active: boolean; until: number }>();
const refreshing = new Set<number>();
const ACTIVE_TTL_MS = 60_000;

function refreshActiveUser(id: number) {
  if (refreshing.has(id)) return;
  refreshing.add(id);
  try {
    createDbPool()
      .query<{ is_active: boolean | null }>('SELECT is_active FROM users WHERE id = $1', [id])
      .then((result) => {
        activeUsers.set(id, { active: result.rows[0]?.is_active === true, until: Date.now() + ACTIVE_TTL_MS });
      })
      .catch(() => {
        const previous = activeUsers.get(id)?.active ?? true;
        activeUsers.set(id, { active: previous, until: Date.now() + ACTIVE_TTL_MS });
      })
      .finally(() => {
        refreshing.delete(id);
      });
  } catch {
    // כשל בשליפת מצב המשתמש לא חוסם את בדיקת ההרשאה עצמה.
    refreshing.delete(id);
  }
}

export function isActiveDashboardUser(payload: DashboardPayload | null): boolean {
  if (!payload || typeof payload.id !== 'number') return false;
  const entry = activeUsers.get(payload.id);
  if (entry && entry.until > Date.now()) return entry.active;
  refreshActiveUser(payload.id);
  return entry ? entry.active : true;
}

export function isDashboardRequest(request: Request): boolean {
  return isActiveDashboardUser(readDashboardPayload(request));
}

export function isSystemManager(request: Request): boolean {
  const payload = readDashboardPayload(request);
  if (!payload || !isActiveDashboardUser(payload)) return false;
  const role = String(payload.role || '').trim().toLowerCase();
  return payload.username === 'admin' || ['admin', 'owner', 'super_admin', 'מנהל', 'בעלים'].includes(role);
}

export function genericServerError(error: unknown) {
  console.error(error);
  return NextResponse.json({ error: 'שגיאת שרת. נסה שוב מאוחר יותר.' }, { status: 500 });
}

export function clientIp(request: Request): string {
  return (
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    request.headers.get('x-real-ip') ||
    'unknown'
  );
}

const attempts = new Map<string, { count: number; resetAt: number }>();

export function rateLimit(key: string, limit = 12, windowMs = 60_000): boolean {
  const now = Date.now();
  const current = attempts.get(key);
  if (!current || current.resetAt <= now) {
    attempts.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (current.count >= limit) return false;
  current.count += 1;
  return true;
}

export function sharedSecretAllowed(request: Request, envName: string, headerName: string): boolean {
  const secret = process.env[envName]?.trim();
  if (!secret) return process.env.NODE_ENV !== 'production';
  return safeEqual(request.headers.get(headerName) || '', secret);
}
