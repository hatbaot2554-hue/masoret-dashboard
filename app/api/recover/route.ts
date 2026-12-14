import { NextResponse } from 'next/server';
import crypto from 'crypto';
import { createDbPool } from '../../lib/db';
import { sharedSecretAllowed } from '../../lib/security';

const pool = createDbPool();

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('base64url');
  const hash = crypto.scryptSync(password, salt, 64).toString('base64url');
  return `scrypt$16384$8$1$${salt}$${hash}`;
}

// One-time recovery route. It needs the automation secret and is removed after use.
export async function POST(request: Request) {
  try {
    if (!sharedSecretAllowed(request, 'AUTOMATION_API_SECRET', 'x-automation-secret')) {
      return NextResponse.json({ error: 'לא מורשה' }, { status: 401 });
    }

    const body = await request.json().catch(() => ({})) as { username?: string; newPassword?: string };

    const users = await pool.query(
      `SELECT id, username, role, is_active, LEFT(COALESCE(email, ''), 40) AS email
       FROM users ORDER BY id`
    );

    let updated: string | null = null;
    if (body.newPassword) {
      const password = String(body.newPassword);
      if (password.length < 10 || !/[A-Za-zא-ת]/.test(password) || !/\d/.test(password)) {
        return NextResponse.json({ error: 'הסיסמה חייבת להיות באורך 10 תווים לפחות, עם אות ומספר.' }, { status: 400 });
      }
      const manager = await pool.query(
        `SELECT username FROM users
         WHERE is_active = TRUE
           AND (LOWER(username) = 'admin' OR LOWER(role) IN ('admin', 'owner', 'super_admin'))
         ORDER BY CASE WHEN LOWER(username) = 'admin' THEN 0 ELSE 1 END, id
         LIMIT 1`
      );
      const target = String(body.username || manager.rows[0]?.username || '').trim();
      if (target) {
        const result = await pool.query(
          `UPDATE users SET password_hash = $1, updated_at = NOW()
           WHERE LOWER(username) = LOWER($2) AND is_active = TRUE
           RETURNING username`,
          [hashPassword(password), target]
        );
        updated = result.rows[0]?.username || null;
      }
    }

    return NextResponse.json({ users: users.rows, updated, database: 'ok' });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'שגיאת שרת' }, { status: 500 });
  }
}
