import WebhookRecovery from '../models/WebhookRecovery';
import { isEmailDeliveryConfigured, sendOperationalEmail } from './emailService';

const MINUTE = 60_000;

class TelegramWebhookApiError extends Error {
  constructor(public readonly httpStatus: number, public readonly providerCode?: number) {
    super('Telegram webhook API request failed');
    this.name = 'TelegramWebhookApiError';
  }
}

export class WebhookRecoveryCheckError extends Error {
  readonly failureType: string;
  readonly code?: string | number;
  readonly httpStatus?: number;
  readonly providerCode?: number;

  constructor(public readonly stage: string, error: unknown) {
    super(`Webhook recovery check failed at ${stage}`);
    this.name = 'WebhookRecoveryCheckError';
    const failure = error as { name?: unknown; code?: unknown; cause?: { code?: unknown } } | null;
    this.failureType = typeof failure?.name === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(failure.name)
      ? failure.name : 'UnknownError';
    const code = failure?.code ?? failure?.cause?.code;
    if ((typeof code === 'number' && Number.isFinite(code))
      || (typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(code))) this.code = code;
    if (error instanceof TelegramWebhookApiError) {
      this.httpStatus = error.httpStatus;
      this.providerCode = error.providerCode;
    }
  }
}

export function describeWebhookCheckFailure(error: unknown): string {
  if (!(error instanceof WebhookRecoveryCheckError)) return 'stage=unknown error=UnknownError';
  return `stage=${error.stage} error=${error.failureType}`
    + (error.code !== undefined ? ` code=${error.code}` : '')
    + (error.httpStatus !== undefined ? ` httpStatus=${error.httpStatus}` : '')
    + (error.providerCode !== undefined ? ` providerCode=${error.providerCode}` : '');
}
export type WebhookInfo = {
  url: string;
  pending_update_count: number;
  last_error_date?: number;
  last_error_message?: string;
};
type RecoveryAction = 'register' | 'redeploy';
type RecoveryIncident = { startedAt: number; action: RecoveryAction };
type IncidentStore = {
  load: () => Promise<RecoveryIncident | null>;
  save: (startedAt: number, action: RecoveryAction) => Promise<unknown>;
  clear: (startedAt: number) => Promise<unknown>;
};

export function createWebhookRecovery(options: {
  webhookUrl: string;
  getInfo: () => Promise<WebhookInfo>;
  register: () => Promise<unknown>;
  redeploy?: () => Promise<unknown>;
  claim: (action: RecoveryAction | 'notify', cooldownMs: number) => Promise<boolean>;
  incidents: IncidentStore;
  notify: (message: string) => Promise<unknown>;
  now?: () => number;
}) {
  const now = options.now || Date.now;
  const monitoringSince = now();
  let lastReceivedAt: number | null = null;
  let previousPending = 0;
  let stalledSince: number | null = null;
  let repairAt: number | null = null;
  let checking = false;

  function log(message: string) {
    console.warn('Telegram webhook recovery:', message);
  }

  return {
    recordMessage() { lastReceivedAt = now(); },
    async check() {
      if (checking) return;
      checking = true;
      let stage = 'telegram.getWebhookInfo';
      try {
        const info = await options.getInfo();
        stage = 'mongodb.incident.load';
        const incident = await options.incidents.load();
        if (repairAt === null && incident) repairAt = incident.startedAt;
        const checkedAt = now();
        const wrongUrl = info.url !== options.webhookUrl;
        const pending = info.pending_update_count;
        if (pending === 0 || pending < previousPending || checkedAt - (lastReceivedAt ?? monitoringSince) < 2 * MINUTE) {
          stalledSince = null;
        } else if (stalledSince === null) {
          stalledSince = checkedAt;
        }
        previousPending = pending;
        const stuck = wrongUrl || (stalledSince !== null && checkedAt - stalledSince >= 2 * MINUTE);

        if (!stuck) {
          stage = 'mongodb.cooldown.notify';
          if (incident && !wrongUrl && pending === 0 && lastReceivedAt !== null
            && lastReceivedAt > incident.startedAt && await options.claim('notify', 5 * MINUTE)) {
            try {
              await options.notify(`Telegram webhook delivery recovered.\n\nIncident detected: ${new Date(incident.startedAt).toISOString()}\nRecovery action attempted: ${incident.action === 'redeploy' ? 'Coolify redeployment' : 'webhook re-registration'}.\nDelivery resumed: ${new Date(lastReceivedAt).toISOString()}\nIncoming messages received and Telegram backlog cleared.`);
              await options.incidents.clear(incident.startedAt);
              repairAt = null;
            } catch {
              console.error('Webhook recovery confirmation email failed; will retry after 5 minutes.');
            }
          }
          return;
        }

        // Old Telegram errors alone do not indicate a current outage.
        const diagnostics = `Pending updates: ${pending}. Recent delivery error: ${
          info.last_error_date && checkedAt - info.last_error_date * 1000 < 10 * MINUTE
            ? (info.last_error_message || 'unspecified').slice(0, 300) : 'none'
        }.`;
        if (repairAt === null) {
          stage = 'mongodb.cooldown.register';
          if (!await options.claim('register', 15 * MINUTE)) return;
          stage = 'mongodb.incident.save';
          await options.incidents.save(now(), 'register');
          repairAt = now();
          try {
            await options.register();
            log(`Webhook re-registered without dropping pending updates. ${diagnostics}`);
          } catch {
            log(`Webhook re-registration failed; monitoring will retry recovery. ${diagnostics}`);
          }
          return;
        }

        if (checkedAt - repairAt < 5 * MINUTE) return;
        stage = 'mongodb.cooldown.redeploy';
        if (options.redeploy && await options.claim('redeploy', 360 * MINUTE)) {
          stage = 'mongodb.incident.save';
          await options.incidents.save(repairAt, 'redeploy');
          try {
            await options.redeploy();
            log(`Coolify accepted a redeploy request after webhook repair did not restore delivery. This is not confirmation of recovery. ${diagnostics}`);
          } catch {
            log(`Coolify redeploy request failed. Check Coolify access, token and proxy/runtime logs. ${diagnostics}`);
          }
        } else {
          stage = 'mongodb.cooldown.register';
          if (!await options.claim('register', 15 * MINUTE)) return;
          stage = 'mongodb.incident.save';
          await options.incidents.save(repairAt, 'register');
          try {
            await options.register();
            log(`Delivery still stuck; webhook re-registration retried. Redeploy is unavailable or on cooldown. ${diagnostics}`);
          } catch {
            log(`Delivery still stuck and webhook repair failed. Manual attention needed. ${diagnostics}`);
          }
        }
      } catch (error) {
        throw new WebhookRecoveryCheckError(stage, error);
      } finally {
        checking = false;
      }
    },
  };
}

export function createRecoveryIncidentStore(key: string): IncidentStore {
  return {
    async load() {
      const incident = await WebhookRecovery.findById(key).lean();
      return incident?.startedAt && incident.action
        ? { startedAt: incident.startedAt.getTime(), action: incident.action as RecoveryAction } : null;
    },
    async save(startedAt, action) {
      await WebhookRecovery.updateOne({ _id: key }, {
        $setOnInsert: { startedAt: new Date(startedAt) }, $set: { action },
      }, { upsert: true });
    },
    async clear(startedAt) {
      await WebhookRecovery.deleteOne({ _id: key, startedAt: new Date(startedAt) });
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
  const attempts = method === 'getWebhookInfo' ? 2 : 1;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
        headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      // A proxy may return HTML for a 5xx response; preserve its status without parsing it.
      if (!response.ok) {
        await response.body?.cancel();
        throw new TelegramWebhookApiError(response.status);
      }
      const data = await response.json() as { ok: boolean; result: T; error_code?: number };
      if (!data.ok) throw new TelegramWebhookApiError(response.status,
        typeof data.error_code === 'number' ? data.error_code : undefined);
      return data.result;
    } catch (error) {
      const retryable = error instanceof TelegramWebhookApiError
        ? error.httpStatus >= 500 || (error.providerCode ?? 0) >= 500
        : error instanceof Error && ['TypeError', 'TimeoutError', 'AbortError'].includes(error.name);
      if (attempt + 1 >= attempts || !retryable) throw error;
    }
  }
  throw new Error('Telegram webhook API request failed');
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
    incidents: createRecoveryIncidentStore(`telegram:${token.split(':')[0]}:incident`),
    notify: async (message) => {
      const to = process.env.WEBHOOK_ALERT_EMAIL;
      if (!to || !isEmailDeliveryConfigured()) throw new Error('Recovery email is not configured');
      await sendOperationalEmail(to, 'Deals24: Telegram webhook recovered', message);
    },
  });
  let lastFailureLogAt = 0;
  let lastFailure = '';
  let failedChecks = 0;
  const timer = setInterval(() => {
    void recovery.check().then(() => {
      if (failedChecks) console.info(`Webhook recovery monitoring check succeeded after ${failedChecks} failed check(s).`);
      failedChecks = 0;
      lastFailure = '';
    }).catch((error: unknown) => {
      failedChecks++;
      // Only allowlisted metadata is logged; fetch errors can contain the bot token.
      const failure = describeWebhookCheckFailure(error);
      if (failure !== lastFailure || Date.now() - lastFailureLogAt >= 5 * MINUTE) {
        lastFailureLogAt = Date.now();
        lastFailure = failure;
        console.error(`Webhook recovery check failed; ${failure}; retrying next minute.`);
      }
    });
  }, MINUTE);
  timer.unref();
  console.log(`Webhook recovery enabled; Coolify fallback ${deployUrl && deployToken ? 'enabled' : 'not configured'}.`);
}
