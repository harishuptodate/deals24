import assert from 'node:assert/strict';
import test from 'node:test';
import { renderDealAlertEmail, renderMagicLoginEmail, sendWebhookSilenceEmail } from './emailService';

test('sends webhook silence diagnostics to the configured recipient without a live email request', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.BREVO_API_KEY;
  const originalSender = process.env.BREVO_SENDER_EMAIL;
  process.env.BREVO_API_KEY = 'test-key';
  process.env.BREVO_SENDER_EMAIL = 'sender@example.com';
  try {
    globalThis.fetch = async (url, init) => {
      assert.equal(url, 'https://api.brevo.com/v3/smtp/email');
      assert.ok(init.signal);
      const body = JSON.parse(String(init.body));
      assert.deepEqual(body.to, [{ email: 'operator@example.com' }]);
      assert.match(body.textContent, /at least 60 minutes/);
      assert.match(body.textContent, /No Telegram messages received since/);
      assert.match(body.textContent, /does not confirm a Telegram outage/);
      return new Response(JSON.stringify({ messageId: 'test-message' }), { status: 201 });
    };
    assert.equal(await sendWebhookSilenceEmail({
      to: 'operator@example.com', lastReceivedAt: null, monitoringSince: 0, silenceMinutes: 60,
    }), 'test-message');

    globalThis.fetch = async () => new Response(JSON.stringify({ message: 'Rate limited' }), { status: 429 });
    await assert.rejects(sendWebhookSilenceEmail({
      to: 'operator@example.com', lastReceivedAt: 0, monitoringSince: 0, silenceMinutes: 60,
    }), /Rate limited/);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.BREVO_API_KEY;
    else process.env.BREVO_API_KEY = originalKey;
    if (originalSender === undefined) delete process.env.BREVO_SENDER_EMAIL;
    else process.env.BREVO_SENDER_EMAIL = originalSender;
  }
});

test('renders a collapsible deal email with image and both actions', () => {
  const html = renderDealAlertEmail({
    to: 'buyer@example.com',
    dealTitle: 'Samsung <65-inch> TV',
    dealText: 'Samsung TV\nLimited offer\nhttps://amazon.in/dp/example',
    price: 49999,
    imageUrl: 'https://images.example.com/tv.jpg',
    buyUrl: 'https://amazon.in/dp/example',
    dealUrl: 'https://deals24.vercel.app/deal/1',
    unsubscribeUrl: 'https://api.example.com/api/alerts/unsubscribe/token',
  });

  assert.match(html, /<details/);
  assert.match(html, /<summary/);
  assert.match(html, /Samsung &lt;65-inch&gt; TV/);
  assert.match(html, /https:\/\/images\.example\.com\/tv\.jpg/);
  assert.match(html, />Buy now</);
  assert.match(html, />View deal</);
  assert.doesNotMatch(html, /https:\/\/amazon\.in\/dp\/example<\/p>/);
});

test('renders a secure magic login email', () => {
  const html = renderMagicLoginEmail({
    email: 'buyer@example.com',
    loginUrl: 'https://deals24.vercel.app/auth/verify?token=abc123',
  });

  assert.match(html, /Sign in to Deals24/);
  assert.match(html, /expires in 15 minutes/);
  assert.match(html, /token=abc123/);
});
