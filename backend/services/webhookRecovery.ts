import WebhookRecovery from '../models/WebhookRecovery';
import { isEmailDeliveryConfigured, sendOperationalEmail } from './emailService';

const MINUTE = 60_000;
export type WebhookInfo = {
  url: string;
  pending_update_count: number;
  last_error_date?: number;
  last_error_message?: string;
};
type RecoveryAction = 'register' | 'redeploy';

export function createWebhookRecovery(options: {
  webhookUrl: string;
  getInfo: () => Promise<WebhookInfo>;
  register: () => Promise<unknown>;
  redeploy?: () => Promise<unknown>;
  claim: (action: RecoveryAction, cooldownMs: number) => Promise<boolean>;
  notify: (message: string) => Promise<unknown>;
  now?: () => number;
}) {
  const now = options.now || Date.now;
  let lastReceivedAt = now();
  let previousPending = 0;
  let stalledSince: number | null = null;
  let repairAt: number | null = null;
  let checking = false;

  async function notify(message: string) {
    console.warn('Telegram webhook recovery:', message);
    try { await options.notify(message); }
    catch { console.error('Webhook recovery email failed. Recovery monitoring will continue.'); }
  }

  return {
    recordMessage() { lastReceivedAt = now(); },
    async check() {
      if (checking) return;
      checking = true;
      try {
        const info = await options.getInfo();
        const checkedAt = now();
        const wrongUrl = info.url !== options.webhookUrl;
        const pending = info.pending_update_count;
        if (pending === 0 || pending < previousPending || checkedAt - lastReceivedAt < 2 * MINUTE) {
          stalledSince = null;
        } else if (stalledSince === null) {
          stalledSince = checkedAt;
        }
        previousPending = pending;
        const stuck = wrongUrl || (stalledSince !== null && checkedAt - stalledSince >= 2 * MINUTE);

        if (!stuck) {
          if (repairAt !== null && !wrongUrl && pending === 0) {
            const received = lastReceivedAt > repairAt;
            repairAt = null;
            await notify(received
              ? 'Delivery resumed after webhook recovery; incoming messages received and backlog cleared.'
              : 'Webhook configuration restored and backlog empty. Waiting for an incoming message to confirm delivery.');
          }
          return;
        }

        // Old Telegram errors alone do not indicate a current outage.
        const diagnostics = `Pending updates: ${pending}. Recent delivery error: ${
          info.last_error_date && checkedAt - info.last_error_date * 1000 < 10 * MINUTE
            ? (info.last_error_message || 'unspecified').slice(0, 300) : 'none'
        }.`;
        if (repairAt === null) {
          if (!await options.claim('register', 15 * MINUTE)) return;
          repairAt = now();
          try {
            await options.register();
            await notify(`Webhook re-registered without dropping pending updates. ${diagnostics}`);
          } catch {
            await notify(`Webhook re-registration failed; monitoring will retry recovery. ${diagnostics}`);
          }
          return;
        }

        if (checkedAt - repairAt < 5 * MINUTE) return;
        if (options.redeploy && await options.claim('redeploy', 360 * MINUTE)) {
          try {
            await options.redeploy();
            await notify(`Coolify accepted a redeploy request after webhook repair did not restore delivery. This is not confirmation of recovery. ${diagnostics}`);
          } catch {
            await notify(`Coolify redeploy request failed. Check Coolify access, token and proxy/runtime logs. ${diagnostics}`);
          }
        } else if (await options.claim('register', 15 * MINUTE)) {
          try {
            await options.register();
            await notify(`Delivery still stuck; webhook re-registration retried. Redeploy is unavailable or on cooldown. ${diagnostics}`);
          } catch {
            await notify(`Delivery still stuck and webhook repair failed. Manual attention needed. ${diagnostics}`);
          }
        }
      } finally {
        checking = false;
      }
    },
  };
}

// Claim before acting: a crash or ambiguous API timeout must not cause a deploy loop.
export async function claimWebhookRecovery(key: string, cooldownMs: number): Promise<boolean> {
  try {
    await WebhookRecovery.updateOne({ _id: key }, {
      $setOnInsert: { nextAllowedAt: new Date(0) },
    }, { upsert: true });
  } catch (error) {
    if ((error as { code?: number }).code !== 11000) throw error;
  }
  const now = new Date();
  const result = await WebhookRecovery.updateOne({ _id: key, nextAllowedAt: { $lte: now } }, {
    $set: { nextAllowedAt: new Date(now.getTime() + cooldownMs) },
  });
  return result.modifiedCount === 1;
}

export async function telegramWebhookRequest<T>(token: string, method: 'getWebhookInfo' | 'setWebhook', body = {}): Promise<T> {
  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
    headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await response.json() as { ok: boolean; result: T };
  if (!response.ok || !data.ok) throw new Error('Telegram webhook API request failed');
  return data.result;
}

export async function requestCoolifyRedeploy(url: string, token: string) {
  const response = await fetch(url, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok) throw new Error('Coolify redeploy request failed');
}

let recovery: ReturnType<typeof createWebhookRecovery> | undefined;
export function recordRecoveryWebhookReceipt() { recovery?.recordMessage(); }

export function startWebhookRecovery() {
  if (process.env.NODE_ENV !== 'production' || process.env.WEBHOOK_AUTO_RECOVERY_ENABLED === 'false' || recovery) return;
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const webhookUrl = process.env.WEBHOOK_URL;
  if (!token || !webhookUrl) {
    console.error('Webhook recovery disabled: TELEGRAM_BOT_TOKEN and WEBHOOK_URL are required.');
    return;
  }
  try {
    if (new URL(webhookUrl).protocol !== 'https:') throw new Error();
  } catch {
    console.error('Webhook recovery disabled: WEBHOOK_URL must be an HTTPS URL.');
    return;
  }
  const deployUrl = process.env.COOLIFY_DEPLOY_WEBHOOK;
  const deployToken = process.env.COOLIFY_TOKEN;
  recovery = createWebhookRecovery({
    webhookUrl,
    getInfo: () => telegramWebhookRequest<WebhookInfo>(token, 'getWebhookInfo'),
    register: () => telegramWebhookRequest(token, 'setWebhook', { url: webhookUrl, drop_pending_updates: false }),
    redeploy: deployUrl && deployToken ? () => requestCoolifyRedeploy(deployUrl, deployToken) : undefined,
    claim: (action, cooldown) => claimWebhookRecovery(`telegram:${token.split(':')[0]}:${action}`, cooldown),
    notify: async (message) => {
      const to = process.env.WEBHOOK_ALERT_EMAIL;
      if (to && isEmailDeliveryConfigured()) await sendOperationalEmail(to, 'Deals24: Telegram webhook recovery', message);
    },
  });
  let lastFailureLogAt = 0;
  const timer = setInterval(() => {
    void recovery.check().catch(() => {
      // Do not log fetch errors: their URLs can contain the bot token.
      if (Date.now() - lastFailureLogAt >= 5 * MINUTE) {
        lastFailureLogAt = Date.now();
        console.error('Webhook recovery check failed; retrying next minute. Check Telegram connectivity and MongoDB.');
      }
    });
  }, MINUTE);
  timer.unref();
  console.log(`Webhook recovery enabled; Coolify fallback ${deployUrl && deployToken ? 'enabled' : 'not configured'}.`);
}
