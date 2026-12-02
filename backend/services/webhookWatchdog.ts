import { isEmailDeliveryConfigured, sendWebhookSilenceEmail } from './emailService';

const MINUTE = 60_000;

export function createWebhookWatchdog(options: {
  silenceMs: number;
  cooldownMs: number;
  sendAlert: (lastReceivedAt: number | null, monitoringSince: number) => Promise<unknown>;
  now?: () => number;
}) {
  const now = options.now || Date.now;
  const monitoringSince = now();
  let lastReceivedAt: number | null = null;
  let nextAlertAt = 0;
  let checking = false;

  return {
    recordMessage() {
      lastReceivedAt = now();
      nextAlertAt = 0;
    },
    async check() {
      const checkedAt = now();
      if (checking || checkedAt - (lastReceivedAt ?? monitoringSince) < options.silenceMs
        || checkedAt < nextAlertAt) return;

      checking = true;
      const receiptAtStart = lastReceivedAt;
      try {
        await options.sendAlert(receiptAtStart, monitoringSince);
        if (lastReceivedAt === receiptAtStart) nextAlertAt = now() + options.cooldownMs;
      } catch (error) {
        // Retry delivery without hammering Brevo during an outage.
        if (lastReceivedAt === receiptAtStart) nextAlertAt = now() + 5 * MINUTE;
        throw error;
      } finally {
        checking = false;
      }
    },
  };
}

let watchdog: ReturnType<typeof createWebhookWatchdog> | undefined;

export function recordWebhookMessageReceived() {
  watchdog?.recordMessage();
}

export function startWebhookWatchdog() {
  const to = process.env.WEBHOOK_ALERT_EMAIL?.trim();
  if (process.env.NODE_ENV !== 'production' || !to || watchdog) return;

  const silenceMinutes = Number(process.env.WEBHOOK_SILENCE_MINUTES || 60);
  const cooldownMinutes = Number(process.env.WEBHOOK_ALERT_COOLDOWN_MINUTES || 360);
  if (!isEmailDeliveryConfigured() || !Number.isFinite(silenceMinutes) || silenceMinutes <= 0
    || !Number.isFinite(cooldownMinutes) || cooldownMinutes <= 0) {
    console.error('Webhook watchdog disabled: configure Brevo and positive finite timing values.');
    return;
  }

  watchdog = createWebhookWatchdog({
    silenceMs: silenceMinutes * MINUTE,
    cooldownMs: cooldownMinutes * MINUTE,
    sendAlert: (lastReceivedAt, monitoringSince) => sendWebhookSilenceEmail({
      to, lastReceivedAt, monitoringSince, silenceMinutes,
    }),
  });
  const timer = setInterval(() => {
    void watchdog.check().catch(() => {
      console.error('Webhook silence alert email failed; will retry in 5 minutes.');
    });
  }, MINUTE);
  timer.unref();
  console.log(`Webhook watchdog enabled: alert after ${silenceMinutes} minutes of silence.`);
}
