import { NextResponse } from 'next/server';
import crypto from 'crypto';
import { sharedRateLimit } from '../../lib/sharedRateLimit';
import { customerSession } from '../../lib/customerSession';
import { createDbPool } from '../../lib/db';
import { clientIp, genericServerError, isDashboardRequest, rateLimit, sharedSecretAllowed } from '../../lib/security';
import { ensureCouponsTable, findValidCoupon, redeemCoupon } from '../../lib/coupons';
import { ensureOrderEmailColumns, sendExternalOrderReadyEmail } from '../../lib/orderEmails';

const pool = createDbPool();

function publicOrderId(id: unknown): string {
  // Use the full database id so order numbers are long and unique.
  return String(id || '').replace(/\D/g, '');
}

// מספר ההזמנה שהלקוח רואה: 10000-99999 (5 ספרות), ואז 100000 ומעלה (6 ספרות).
function orderNumberFor(row: Record<string, unknown>): string {
  const value = Number(row.order_number || 0);
  return value > 0 ? String(value) : publicOrderId(row.id);
}

function matchesOrderNumber(row: Record<string, unknown>, wanted: string): boolean {
  const clean = wanted.replace(/\s/g, '');
  return orderNumberFor(row) === clean || publicOrderId(row.id) === clean ||
    String(row.external_order_id || '').replace(/\s/g, '') === clean;
}

const statusLabels: Record<string, string> = {
  pending: 'הזמנה בתהליך',
  needs_care: 'הזמנה בתהליך',
  ai_draft: 'הזמנה בתהליך',
  ai_ready_for_source_submit: 'הזמנה בעיבוד',
  source_submit_in_progress: 'הזמנה בעיבוד',
  source_submit_simulated: 'הזמנה בעיבוד',
  warehouse_processing: 'הזמנה בעיבוד',
  warehouse_backorder: 'הזמנה בעיבוד',
  supplier_to_customer_warehouse: 'הזמנה בעיבוד',
  confirmed: 'הזמנה בעיבוד',
  shipped: 'נשלח',
  delivered: 'נמסר',
  cancelled: 'בוטל'
};

function publicOrder(row: Record<string, unknown>) {
  const status = String(row.status || 'pending');
  return {
    id: row.id,
    created_at: row.created_at,
    external_order_id: row.external_order_id,
    total_price: row.total_price,
    payment_method: row.payment_method,
    status,
    items: (Array.isArray(row.items) ? row.items : []).map((item: Record<string, unknown>) => ({
      name: item.name, quantity: item.quantity, price: item.price, image: item.image,
      sourceProductId: item.sourceProductId, variationId: item.variationId,
    })),
    order_number: Number(row.order_number || 0) || null,
    our_order_id: orderNumberFor(row),
    date: new Date(String(row.created_at)).toLocaleDateString('he-IL'),
    status_he: statusLabels[status] || 'הזמנה בתהליך',
    customer_status: statusLabels[status] || 'הזמנה בתהליך',
  };
}

async function createOrdersSchema() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS orders (
      id SERIAL PRIMARY KEY,
      customer_name TEXT,
      customer_phone TEXT,
      customer_email TEXT,
      customer_address TEXT,
      items JSONB DEFAULT '[]'::jsonb,
      total_price NUMERIC DEFAULT 0,
      cost_price NUMERIC DEFAULT 0,
      profit NUMERIC DEFAULT 0,
      payment_method TEXT DEFAULT 'pending',
      notes TEXT,
      source TEXT DEFAULT 'direct',
      utm_source TEXT,
      auto_submitted BOOLEAN DEFAULT FALSE,
      checkout_url TEXT,
      external_order_id TEXT,
      external_order_email_sent_at TIMESTAMPTZ,
      status TEXT DEFAULT 'pending',
      coupon_code TEXT,
      coupon_discount NUMERIC DEFAULT 0,
      admin_notes JSONB DEFAULT '[]'::jsonb,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )
  `)
  await pool.query(`
    ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS customer_name TEXT,
    ADD COLUMN IF NOT EXISTS customer_phone TEXT,
    ADD COLUMN IF NOT EXISTS customer_email TEXT,
    ADD COLUMN IF NOT EXISTS customer_address TEXT,
    ADD COLUMN IF NOT EXISTS items JSONB DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS total_price NUMERIC DEFAULT 0,
    ADD COLUMN IF NOT EXISTS cost_price NUMERIC DEFAULT 0,
    ADD COLUMN IF NOT EXISTS profit NUMERIC DEFAULT 0,
    ADD COLUMN IF NOT EXISTS payment_method TEXT DEFAULT 'pending',
    ADD COLUMN IF NOT EXISTS notes TEXT,
    ADD COLUMN IF NOT EXISTS source TEXT DEFAULT 'direct',
    ADD COLUMN IF NOT EXISTS utm_source TEXT,
    ADD COLUMN IF NOT EXISTS auto_submitted BOOLEAN DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS checkout_url TEXT,
    ADD COLUMN IF NOT EXISTS external_order_id TEXT,
    ADD COLUMN IF NOT EXISTS external_order_email_sent_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'pending',
    ADD COLUMN IF NOT EXISTS coupon_code TEXT,
    ADD COLUMN IF NOT EXISTS coupon_discount NUMERIC DEFAULT 0,
    ADD COLUMN IF NOT EXISTS admin_notes JSONB DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW()
  `)
  await pool.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS idempotency_key TEXT, ADD COLUMN IF NOT EXISTS request_hash TEXT`)
  await pool.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS order_number INTEGER`)
  await pool.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ`)
  await pool.query(`CREATE TABLE IF NOT EXISTS order_number_counter (id INTEGER PRIMARY KEY, last_number INTEGER NOT NULL DEFAULT 9999)`)
  await pool.query(`INSERT INTO order_number_counter (id, last_number) VALUES (1, 9999) ON CONFLICT (id) DO NOTHING`)
  await pool.query(`UPDATE order_number_counter SET last_number = GREATEST(last_number, COALESCE((SELECT MAX(order_number) FROM orders), 9999)) WHERE id = 1`)
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS orders_order_number_unique ON orders(order_number)`)
  await pool.query(`CREATE INDEX IF NOT EXISTS orders_created_at_idx ON orders(created_at DESC)`)
  await pool.query(`CREATE INDEX IF NOT EXISTS orders_status_idx ON orders(status)`)
  await pool.query(`CREATE INDEX IF NOT EXISTS orders_deleted_at_idx ON orders(deleted_at)`)
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS orders_idempotency_key_unique ON orders(idempotency_key)`)
}

let ordersSchemaReady: Promise<void> | null = null;

// בודקים את הסכימה פעם אחת לתהליך, ולא בכל בקשה.
async function ensureOrdersTable() {
  if (!ordersSchemaReady) {
    ordersSchemaReady = createOrdersSchema().catch((error) => {
      ordersSchemaReady = null;
      throw error;
    })
  }
  await ordersSchemaReady
}

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url)
    const status = searchParams.get('status')
    const autoSubmitted = searchParams.get('auto_submitted')
    const orderNumber = searchParams.get('order')?.trim()
    const email = searchParams.get('email')?.trim().toLowerCase()
    const account = searchParams.get('account')?.trim()
    const contact = searchParams.get('contact')?.trim() || ''

    if (orderNumber && contact && !contact.includes('@')) {
      if (!await sharedRateLimit(`track-phone:${clientIp(request)}`, 10, 10 * 60 * 1000)) {
        return NextResponse.json({ error: 'יותר מדי בקשות. נסה שוב בעוד כמה דקות.' }, { status: 429 })
      }
      const digits = contact.replace(/\D/g, '')
      if (!digits) {
        return NextResponse.json({ error: 'מספר טלפון לא תקין' }, { status: 400 })
      }
      const phoneRows = await pool.query(
        `SELECT * FROM orders WHERE deleted_at IS NULL AND regexp_replace(COALESCE(customer_phone, ''), '\D', '', 'g') = $1 ORDER BY created_at DESC LIMIT 50`,
        [digits]
      )
      const phoneOrder = phoneRows.rows.find(row => matchesOrderNumber(row, orderNumber))
      if (!phoneOrder) {
        return NextResponse.json({ error: 'הזמנה לא נמצאה' }, { status: 404 })
      }
      return NextResponse.json({ order: publicOrder(phoneOrder) })
    }

    if (orderNumber && email) {
      if (!customerSession(request, email) && !isDashboardRequest(request)) return NextResponse.json({ error: 'יש להתחבר לחשבון באמצעות קוד האימות לפני צפייה בהזמנה.' }, { status: 401 });
      const result = await pool.query(
        `SELECT * FROM orders WHERE deleted_at IS NULL AND LOWER(customer_email) = LOWER($1) ORDER BY created_at DESC LIMIT 50`,
        [email]
      )
      const normalizedOrderNumber = orderNumber.replace(/\s/g, '')
      const order = result.rows.find(row => matchesOrderNumber(row, normalizedOrderNumber))
      if (!order) {
        return NextResponse.json({ error: 'הזמנה לא נמצאה' }, { status: 404 })
      }
      return NextResponse.json({
        order: publicOrder(order)
      })
    }

    if (account) {
      if (!customerSession(request, account) && !isDashboardRequest(request)) return NextResponse.json({ error: 'נדרש אימות כניסה' }, { status: 401 });
      if (!rateLimit(`account-orders:${clientIp(request)}:${account.toLowerCase()}`, 20, 10 * 60 * 1000)) {
        return NextResponse.json({ error: 'יותר מדי בקשות. נסה שוב בעוד כמה דקות.' }, { status: 429 })
      }
      const isEmail = account.includes('@')
      const normalizedPhone = account.replace(/\D/g, '')
      const result = isEmail
        ? await pool.query(
            `SELECT * FROM orders WHERE deleted_at IS NULL AND LOWER(customer_email) = LOWER($1) ORDER BY created_at DESC LIMIT 100`,
            [account]
          )
        : await pool.query(
            `SELECT * FROM orders WHERE deleted_at IS NULL AND regexp_replace(COALESCE(customer_phone, ''), '\\D', '', 'g') = $1 ORDER BY created_at DESC LIMIT 100`,
            [normalizedPhone]
          )

      return NextResponse.json({ orders: result.rows.map(publicOrder) })
    }

    if (!isDashboardRequest(request)) {
      return NextResponse.json({ error: 'לא מורשה' }, { status: 401 })
    }

    // חיפוש, סינון ועימוד בצד השרת. הדפדפן מקבל עמוד אחד בלבד.
    const q = (searchParams.get('q') || '').trim().toLowerCase()
    const field = (searchParams.get('field') || 'all').trim()
    const limit = Math.min(Math.max(Math.trunc(Number(searchParams.get('limit') || 50)) || 50, 1), 200)
    const offset = Math.max(Math.trunc(Number(searchParams.get('offset') || 0)) || 0, 0)

    const conditions: string[] = ['deleted_at IS NULL']
    const params: string[] = []

    if (status && status !== 'all') {
      params.push(status)
      conditions.push(`status = $${params.length}`)
    }

    if (autoSubmitted === 'false') {
      conditions.push(`(auto_submitted = FALSE OR auto_submitted IS NULL)`)
    }

    if (q) {
      params.push(`%${q}%`)
      const like = `$${params.length}`
      const byNumber = `(CAST(order_number AS TEXT) LIKE ${like} OR LOWER(COALESCE(external_order_id, '')) LIKE ${like} OR CAST(id AS TEXT) LIKE ${like})`
      const byEmail = `LOWER(COALESCE(customer_email, '')) LIKE ${like}`
      const byCustomer = `(LOWER(COALESCE(customer_name, '')) LIKE ${like} OR COALESCE(customer_phone, '') LIKE ${like})`
      const byProducts = `LOWER(COALESCE(items::text, '')) LIKE ${like}`
      if (field === 'order' || field === 'orderNumber') {
        conditions.push(byNumber)
      } else if (field === 'name') {
        conditions.push(byEmail)
      } else if (field === 'customer') {
        conditions.push(byCustomer)
      } else if (field === 'products') {
        conditions.push(byProducts)
      } else {
        conditions.push(`(${byNumber} OR ${byEmail} OR ${byCustomer} OR ${byProducts} OR LOWER(COALESCE(customer_address, '')) LIKE ${like})`)
      }
    }

    const where = conditions.length > 0 ? ' WHERE ' + conditions.join(' AND ') : ''
    const [page, totals, counts] = await Promise.all([
      pool.query(`SELECT * FROM orders${where} ORDER BY created_at DESC LIMIT ${limit} OFFSET ${offset}`, params),
      pool.query(`SELECT COUNT(*)::int AS total FROM orders${where}`, params),
      pool.query(`SELECT status, COUNT(*)::int AS count FROM orders WHERE deleted_at IS NULL GROUP BY status`),
    ])

    const statusCounts: Record<string, number> = { all: 0 }
    for (const row of counts.rows as { status: string | null; count: number }[]) {
      const key = row.status || 'pending'
      statusCounts[key] = (statusCounts[key] || 0) + Number(row.count || 0)
      statusCounts.all += Number(row.count || 0)
    }

    return NextResponse.json({
      orders: page.rows,
      total: Number((totals.rows[0] as { total?: number } | undefined)?.total || 0),
      limit,
      offset,
      counts: statusCounts,
    })
  } catch (e: unknown) {
    return genericServerError(e)
  }
}

export async function POST(request: Request) {
  try {
    if (!sharedSecretAllowed(request, 'DASHBOARD_ORDERS_API_SECRET', 'x-dashboard-orders-secret')) {
      return NextResponse.json({ error: 'לא מורשה' }, { status: 401 })
    }
    if (!await sharedRateLimit(`create-order:${clientIp(request)}`, 100, 10 * 60 * 1000)) {
      return NextResponse.json({ error: 'יותר מדי בקשות. נסה שוב בעוד כמה דקות.' }, { status: 429 })
    }
    const body = await request.json() as {
      customer_name: string
      customer_phone: string
      customer_email: string
      customer_address: string
      items: unknown
      total_price: number
      shipping_price?: number
      cost_price: number
      profit: number
      payment_method: string
      notes: string
      source: string
      utm_source: string
      coupon?: { code?: string; id?: number; discount?: number }
    }
    const requestKey = request.headers.get('idempotency-key');
    if (!requestKey || !/^[a-f0-9-]{36}$/i.test(requestKey)) return NextResponse.json({ error: 'חסר מזהה בקשה תקין' }, { status: 400 });
    const requestHash = crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex');

    const {
      customer_name, customer_phone, customer_email, customer_address,
      items, cost_price, payment_method, source, utm_source
    } = body
    let total_price = body.total_price
    let profit = body.profit
    let notes = body.notes

    const shippingPrice = Number(body.shipping_price || 0)
    if (![Number(total_price), Number(cost_price || 0), shippingPrice].every(value => Number.isFinite(value) && value >= 0)) {
      return NextResponse.json({ error: 'סכומי ההזמנה אינם תקינים' }, { status: 400 })
    }
    await ensureOrdersTable()

    const couponCode = body.coupon?.code ? String(body.coupon.code).trim().toUpperCase() : ''
    if (couponCode) await ensureCouponsTable(pool)
    const client = await pool.connect()
    try {
    await client.query('BEGIN')
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [requestKey])
    const existing = await client.query('SELECT * FROM orders WHERE idempotency_key = $1', [requestKey])
    if (existing.rows.length) {
      await client.query('COMMIT')
      if (existing.rows[0].request_hash !== requestHash) return NextResponse.json({ error: 'הבקשה השתנתה. יש לרענן ולשלוח מחדש.' }, { status: 409 })
      return NextResponse.json(publicOrder(existing.rows[0]))
    }
    let couponDiscount = 0
    if (couponCode) {
      const match = await findValidCoupon(client, {
        code: couponCode,
        email: customer_email,
        phone: customer_phone,
        subtotal: Number(total_price || 0),
      }, { lock: true, schemaReady: true })
      if (!match) {
        await client.query('ROLLBACK')
        return NextResponse.json({ error: 'הקופון לא תקין או שכבר נוצל' }, { status: 400 })
      }
      couponDiscount = match.discount
      const redeemed = await redeemCoupon(client, Number(match.coupon.id), couponDiscount, true)
      if (!redeemed) {
        await client.query('ROLLBACK')
        return NextResponse.json({ error: 'הקופון כבר נוצל. יש לרענן את הסל.' }, { status: 409 })
      }
      total_price = Math.max(0, Number(total_price || 0) - couponDiscount)
      profit = Number(total_price || 0) - Number(cost_price || 0)
      notes = [notes, `קופון ${match.coupon.code}: הנחה ₪${couponDiscount}`].filter(Boolean).join(' | ')
    }

    total_price = Number(total_price) + shippingPrice
    profit = total_price - Number(cost_price || 0)

    // המספר הבא נלקח ממונה קבוע. מספר של הזמנה שנמחקה לא חוזר לשימוש.
    // המונה מתעדכן באותה טרנזקציה, ולכן כשל לא שורף מספר.
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('order-number', 0))")
    const nextNumber = await client.query(
      "UPDATE order_number_counter SET last_number = GREATEST(last_number + 1, 10000) WHERE id = 1 RETURNING last_number AS value"
    )
    const orderNumber = Number(nextNumber.rows[0]?.value || 10000)
    const result = await client.query(
      `INSERT INTO orders (
        customer_name, customer_phone, customer_email, customer_address,
        items, total_price, cost_price, profit, payment_method,
        notes, source, utm_source, auto_submitted, status, coupon_code, coupon_discount, idempotency_key, request_hash, order_number
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19) RETURNING *`,
      [
        customer_name, customer_phone, customer_email, customer_address,
        JSON.stringify(items), total_price, cost_price || 0, profit || 0,
        payment_method, notes, source || 'direct', utm_source || '',
        false, 'pending', couponCode || null, couponDiscount, requestKey, requestHash,
        orderNumber
      ]
    )
    await client.query('COMMIT')
    return NextResponse.json(publicOrder(result.rows[0]))
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  } catch (e: unknown) {
    return genericServerError(e)
  }
}

export async function PATCH(request: Request) {
  try {
    if (!isDashboardRequest(request)) {
      return NextResponse.json({ error: 'לא מורשה' }, { status: 401 })
    }

    const body = await request.json() as {
      id: string
      auto_submitted?: boolean
      checkout_url?: string
      external_order_id?: string
      status?: string
      admin_notes?: unknown
    }

    const { id, auto_submitted, checkout_url, external_order_id, status, admin_notes } = body

    if (!id) {
      return NextResponse.json({ error: 'חסר id' }, { status: 400 })
    }

    const updates: string[] = []
    const values: (string | boolean)[] = []

    await pool.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS admin_notes JSONB DEFAULT '[]'::jsonb`).catch(() => {})
    await ensureOrderEmailColumns(pool).catch(() => {})

    if (auto_submitted !== undefined) {
      values.push(auto_submitted)
      updates.push(`auto_submitted = $${values.length}`)
    }
    if (checkout_url !== undefined) {
      values.push(checkout_url)
      updates.push(`checkout_url = $${values.length}`)
    }
    if (external_order_id !== undefined) {
      values.push(external_order_id)
      updates.push(`external_order_id = $${values.length}`)
    }
    if (status !== undefined) {
      values.push(status)
      updates.push(`status = $${values.length}`)
    }
    if (admin_notes !== undefined) {
      values.push(JSON.stringify(admin_notes))
      updates.push(`admin_notes = $${values.length}::jsonb`)
    }

    if (updates.length === 0) {
      return NextResponse.json({ error: 'אין מה לעדכן' }, { status: 400 })
    }

    values.push(id)
    const result = await pool.query(
      `UPDATE orders SET ${updates.join(', ')} WHERE id = $${values.length} RETURNING *`,
      values
    )

    if (result.rows[0]?.external_order_id) {
      await sendExternalOrderReadyEmail(pool, result.rows[0]).catch((error) => {
        console.error('External order email failed', error)
      })
    }

    return NextResponse.json(result.rows[0])
  } catch (e: unknown) {
    return genericServerError(e)
  }
}
