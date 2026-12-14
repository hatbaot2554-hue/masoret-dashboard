import { NextResponse } from 'next/server';
import { isDashboardRequest, genericServerError, sharedSecretAllowed } from '../../../lib/security';
import { createDbPool } from '../../../lib/db';
import { ensureOrderEmailColumns, sendExternalOrderReadyEmail } from '../../../lib/orderEmails';

const pool = createDbPool();

// מחיקה רכה: ההזמנה נשארת במסד, מסומנת deleted_at, ולא מוצגת יותר ללקוח.
// המספר שלה לא חוזר לשימוש, כי מונה מספרי ההזמנה רק עולה.
function canDeleteOrder(request: Request): boolean {
  if (isDashboardRequest(request)) return true
  if (sharedSecretAllowed(request, 'DASHBOARD_ORDERS_API_SECRET', 'x-dashboard-orders-secret')) return true
  return sharedSecretAllowed(request, 'AUTOMATION_API_SECRET', 'x-automation-secret')
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function PATCH(request: Request, { params }: { params: { id: string } }) {
  try {
    if (!isDashboardRequest(request)) {
      return NextResponse.json({ error: 'לא מורשה' }, { status: 401 })
    }

    const id = params.id
    const body = await request.json() as {
      auto_submitted?: boolean
      checkout_url?: string
      external_order_id?: string
      status?: string
      admin_notes?: unknown
    }

    const { auto_submitted, checkout_url, external_order_id, status, admin_notes } = body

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

    if (result.rows.length === 0) {
      return NextResponse.json({ error: 'הזמנה לא נמצאה' }, { status: 404 })
    }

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

export async function GET(request: Request, { params }: { params: { id: string } }) {
  try {
    if (!isDashboardRequest(request)) {
      return NextResponse.json({ error: 'לא מורשה' }, { status: 401 })
    }

    const result = await pool.query('SELECT * FROM orders WHERE id = $1', [params.id])

    if (result.rows.length === 0) {
      return NextResponse.json({ error: 'הזמנה לא נמצאה' }, { status: 404 })
    }

    return NextResponse.json(result.rows[0])
  } catch (e: unknown) {
    return genericServerError(e)
  }
}

export async function DELETE(request: Request, { params }: { params: { id: string } }) {
  try {
    if (!canDeleteOrder(request)) {
      return NextResponse.json({ error: 'לא מורשה' }, { status: 401 })
    }

    const id = String(params.id || '').trim()
    if (!uuidPattern.test(id)) {
      return NextResponse.json({ error: 'מזהה הזמנה לא תקין' }, { status: 400 })
    }

    await pool.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ`).catch(() => {})
    const result = await pool.query(
      `UPDATE orders SET deleted_at = NOW() WHERE id = $1 AND deleted_at IS NULL RETURNING id, order_number`,
      [id]
    )

    if (result.rows.length === 0) {
      return NextResponse.json({ error: 'הזמנה לא נמצאה' }, { status: 404 })
    }

    return NextResponse.json({ success: true, id: result.rows[0].id, order_number: result.rows[0].order_number })
  } catch (e: unknown) {
    return genericServerError(e)
  }
}
