import { Pool } from "pg";
type CouponDatabase = Pick<Pool, 'query'>;

export type CouponValidationInput = {
  code?: string;
  email?: string;
  phone?: string;
  subtotal?: number;
};

function normalizeCode(value?: string) {
  return String(value || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function normalizeEmail(value?: string) {
  return String(value || "").trim().toLowerCase();
}

function normalizePhone(value?: string) {
  return String(value || "").replace(/\D/g, "");
}

export function generateCouponCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 5; i += 1) {
    code += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return code;
}

// הסכימה מנוהלת על ידי מיגרציות (dash/db/migrations). אין יצירת טבלה בזמן ריצה.
export async function ensureCouponsTable() {
  return;
}

export async function findValidCoupon(pool: CouponDatabase, input: CouponValidationInput, options: { lock?: boolean; schemaReady?: boolean } = {}) {
  if (!options.schemaReady) await ensureCouponsTable();
  const code = normalizeCode(input.code);
  const email = normalizeEmail(input.email);
  const phone = normalizePhone(input.phone);
  const subtotal = Math.max(0, Number(input.subtotal || 0));

  const conditions: string[] = [];
  const params: string[] = [];

  if (code) {
    params.push(code);
    conditions.push(`UPPER(code) = $${params.length}`);
  }
  if (!code && email) {
    params.push(email);
    conditions.push(`LOWER(COALESCE(owner_email, '')) = $${params.length}`);
  }
  if (!code && phone) {
    params.push(phone);
    conditions.push(`regexp_replace(COALESCE(owner_phone, ''), '\\D', '', 'g') = $${params.length}`);
  }

  if (!conditions.length) return null;

  const result = await pool.query(
    `
      SELECT *
      FROM coupons
      WHERE (${conditions.join(" OR ")})
        AND status = 'active'
        AND used_count < usage_limit
        AND (expires_at IS NULL OR expires_at > NOW())
      ORDER BY
        CASE WHEN UPPER(COALESCE(code, '')) = $1 THEN 0 ELSE 1 END,
        created_at DESC
      LIMIT 1 ${options.lock ? 'FOR UPDATE' : ''}
    `,
    params
  );

  const coupon = result.rows[0];
  if (!coupon) return null;

  const benefitType = String(coupon.benefit_type || "percent");
  const benefitValue = Number(coupon.benefit_value || 0);
  const remainingValue = coupon.remaining_value === null ? null : Number(coupon.remaining_value || 0);
  const discount =
    benefitType === "fixed"
      ? Math.min(subtotal, remainingValue ?? benefitValue)
      : Math.min(subtotal, Math.round((subtotal * benefitValue) / 100));

  if (discount <= 0) return null;

  return {
    coupon,
    discount,
    publicCoupon: {
      id: coupon.id,
      code: coupon.code,
      benefitType,
      benefitValue,
      discount,
      ownerName: coupon.owner_name,
      expiresAt: coupon.expires_at,
    },
  };
}

export async function redeemCoupon(pool: CouponDatabase, couponId: number, discount: number, schemaReady = false) {
  if (!schemaReady) await ensureCouponsTable();
  const result = await pool.query(
    `
      UPDATE coupons
      SET used_count = used_count + 1,
          remaining_value = CASE
            WHEN benefit_type = 'fixed' AND remaining_value IS NOT NULL THEN GREATEST(remaining_value - $2, 0)
            ELSE remaining_value
          END,
          status = CASE
            WHEN usage_limit <= used_count + 1 THEN 'used'
            WHEN benefit_type = 'fixed' AND remaining_value IS NOT NULL AND GREATEST(remaining_value - $2, 0) <= 0 THEN 'used'
            ELSE status
          END,
          used_at = NOW(),
          updated_at = NOW()
      WHERE id = $1
        AND status = 'active'
        AND used_count < usage_limit
      RETURNING *
    `,
    [couponId, discount]
  );
  return result.rows[0] || null;
}
