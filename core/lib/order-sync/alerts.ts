// Order sync alerts by email through Resend (https://resend.com/docs/api-reference/emails/send-email).
// Needs RESEND_API_KEY and P21_ORDER_SYNC_ALERT_FROM (an address on a domain
// verified in Resend). Without them alerts only go to the server log.

const DEFAULT_ALERT_TO = 'joe.nair@gitool.com';

export async function sendSyncAlert(subject: string, lines: string[]): Promise<void> {
  const text = lines.join('\n');

  // Always log, so the alert is in Vercel logs even if the email fails.
  // eslint-disable-next-line no-console
  console.error(`[p21-order-sync] ALERT: ${subject}\n${text}`);

  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.P21_ORDER_SYNC_ALERT_FROM;
  const to = (process.env.P21_ORDER_SYNC_ALERT_TO ?? DEFAULT_ALERT_TO)
    .split(',')
    .map((address) => address.trim())
    .filter(Boolean);

  if (!apiKey || !from) {
    // eslint-disable-next-line no-console
    console.error(
      '[p21-order-sync] RESEND_API_KEY / P21_ORDER_SYNC_ALERT_FROM not set; alert not emailed',
    );

    return;
  }

  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to, subject: `[P21 order sync] ${subject}`, text }),
      cache: 'no-store',
    });

    if (!response.ok) {
      // eslint-disable-next-line no-console
      console.error(
        `[p21-order-sync] alert email failed: ${response.status} ${await response.text()}`,
      );
    }
  } catch (error) {
    // eslint-disable-next-line no-console
    console.error('[p21-order-sync] alert email failed:', error);
  }
}
