type EmailResult = { success: boolean; error?: string };

const TEST_SENDER = "מסורת <onboarding@resend.dev>";

export function alertRecipients(): string[] {
  return (process.env.DASHBOARD_ALERT_EMAIL || process.env.ADMIN_EMAIL || process.env.OWNER_EMAIL || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function cleanSender(value?: string | null): string {
  return String(value || "").trim();
}

// כתובת השולח של מיילים פנימיים (התראות לבעלים).
export function systemFromAddress(): string {
  return cleanSender(process.env.RESEND_FROM_EMAIL) || TEST_SENDER;
}

// כתובת השולח של מיילים ללקוחות. אפשר להפריד אותה מההתראות הפנימיות.
export function customerFromAddress(): string {
  return cleanSender(process.env.CUSTOMER_EMAIL_FROM) || systemFromAddress();
}

// דיווח מצב בלי לחשוף את המפתח. משמש את לשונית בריאות האתר.
export function emailReadiness() {
  const from = customerFromAddress();
  const usingTestSender = /@resend\.dev/i.test(from);
  return {
    from,
    usingTestSender,
    hasKey: Boolean(process.env.RESEND_API_KEY),
    canSendToCustomers: Boolean(process.env.RESEND_API_KEY) && !usingTestSender,
    detail: usingTestSender
      ? "השליחה יוצאת מכתובת הבדיקה של Resend. במצב הזה Resend מעביר מייל רק לבעל החשבון, ולכן מייל ללקוח לא יגיע."
      : "השליחה יוצאת מכתובת בדומיין מאומת, ולכן אפשר לשלוח מייל ללקוח.",
    nextStep: usingTestSender
      ? "אמת דומיין ב-Resend ואז הגדר CUSTOMER_EMAIL_FROM עם כתובת בדומיין הזה."
      : undefined,
  };
}

async function sendResend(
  to: string[],
  subject: string,
  html: string,
  from: string,
  replyTo?: string
): Promise<EmailResult> {
  if (!to.length) return { success: false, error: "No recipients configured" };
  if (!process.env.RESEND_API_KEY) return { success: false, error: "RESEND_API_KEY is not configured" };

  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to,
        subject,
        html,
        ...(replyTo ? { reply_to: replyTo } : {}),
      }),
    });

    if (!response.ok) {
      const body = await response.text().catch(() => "");
      return { success: false, error: `Resend returned ${response.status}${body ? `: ${body.slice(0, 200)}` : ""}` };
    }
    return { success: true };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : "Email send failed" };
  }
}

export async function sendSystemEmail(to: string[], subject: string, html: string): Promise<EmailResult> {
  return sendResend(to, subject, html, systemFromAddress());
}

// מייל ללקוח. התשובה של הלקוח חוזרת לתיבת הבעלים.
export async function sendCustomerEmail(to: string[], subject: string, html: string): Promise<EmailResult> {
  return sendResend(to, subject, html, customerFromAddress(), alertRecipients()[0]);
}
