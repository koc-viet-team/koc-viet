import assert from 'node:assert/strict';
import test from 'node:test';
import nodemailer from 'nodemailer';
import { sendAccountReviewEmail, sendTransactionalEmail } from './smtp.js';

const env = {
  BREVO_API_KEY: 'test-brevo-key',
  EMAIL_FROM_ADDRESS: 'kocviet@netviettv.com.vn',
  EMAIL_FROM_NAME: 'KOC Việt',
};

test('sends an approval email for an approved KOC account', async (t) => {
  let request: { url: string; init: RequestInit } | undefined;
  t.mock.method(globalThis, 'fetch', async (url: string | URL | Request, init?: RequestInit) => {
    request = { url: String(url), init: init || {} };
    return Response.json({ messageId: 'approval-test' });
  });

  const result = await sendAccountReviewEmail(env, 'koc@example.com', {
    role: 'koc',
    name: 'Nguyễn Văn A',
    status: 'active',
  });

  assert.equal(result.messageId, 'approval-test');
  assert.equal(request?.url, 'https://api.brevo.com/v3/smtp/email');
  const payload = JSON.parse(String(request?.init.body));
  assert.deepEqual(payload.sender, { name: 'KOC Việt', email: 'kocviet@netviettv.com.vn' });
  assert.equal(payload.to[0].email, 'koc@example.com');
  assert.match(payload.subject, /đã được duyệt/i);
  assert.match(payload.textContent, /đã được kích hoạt/i);
  assert.deepEqual(payload.tags, ['account-review', 'KOC', 'approved']);
});

test('includes the rejection reason in a business review email', async (t) => {
  let payload: any;
  t.mock.method(globalThis, 'fetch', async (_url: string | URL | Request, init?: RequestInit) => {
    payload = JSON.parse(String(init?.body));
    return Response.json({ messageId: 'rejection-test' });
  });

  await sendAccountReviewEmail(env, 'business@example.com', {
    role: 'business',
    name: 'Công ty A',
    status: 'rejected',
    reason: 'Thiếu giấy phép kinh doanh',
  });

  assert.match(payload.textContent, /Thiếu giấy phép kinh doanh/);
  assert.deepEqual(payload.tags, ['account-review', 'doanh nghiệp', 'rejected']);
});

test('requires an explicit sender instead of falling back to the old sender', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => Response.json({ messageId: 'unexpected' }));
  for (const address of [undefined, '', '   ']) {
    await assert.rejects(sendTransactionalEmail({ ...env, EMAIL_FROM_ADDRESS: address }, {
      to: 'recipient@example.com', subject: 'Test', htmlContent: '<p>Test</p>', textContent: 'Test',
    }), /Thiếu cấu hình EMAIL_FROM_ADDRESS/);
  }
  assert.equal(fetchMock.mock.callCount(), 0);
});

// ---------- SMTP fallback (Gmail App Password) ----------
// All transports are mocked: no test talks to Brevo or a real SMTP server.

const smtpEnv = {
  ...env,
  SMTP_HOST: 'smtp.example.test',
  SMTP_PORT: '587',
  SMTP_USER: 'sender@example.test',
  SMTP_PASS: 'abcd efgh ijkl mnop',
};
const otpMail = { to: 'koc@example.com', subject: 'OTP', htmlContent: '<p>123456</p>', textContent: '123456' };

function mockSmtp(t: any, behaviour: (mail: any) => any = () => ({ messageId: 'smtp-ok' })) {
  const calls: { options: any; mail: any }[] = [];
  const factory = t.mock.method(nodemailer, 'createTransport', (options: any) => ({
    async sendMail(mail: any) {
      calls.push({ options, mail });
      return behaviour(mail);
    },
    close() {},
  }));
  return { calls, factory };
}

test('auto: uses Brevo and does not touch SMTP when Brevo succeeds', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ messageId: 'brevo-ok' }));
  const smtp = mockSmtp(t);
  const result = await sendTransactionalEmail(smtpEnv, otpMail);
  assert.deepEqual(result, { messageId: 'brevo-ok', provider: 'brevo' });
  assert.equal(smtp.factory.mock.callCount(), 0);
});

test('auto: falls back to SMTP when Brevo rejects the email', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ message: 'unrecognised IP' }, { status: 401 }));
  t.mock.method(console, 'warn', () => {});
  const smtp = mockSmtp(t);
  const result = await sendTransactionalEmail(smtpEnv, otpMail);
  assert.deepEqual(result, { messageId: 'smtp-ok', provider: 'smtp' });
  assert.equal(smtp.calls.length, 1);
  const { options, mail } = smtp.calls[0];
  assert.equal(options.host, 'smtp.example.test');
  assert.equal(options.port, 587);
  assert.equal(options.secure, false);
  assert.equal(options.requireTLS, true);
  assert.deepEqual(options.auth, { user: 'sender@example.test', pass: 'abcdefghijklmnop' });
  assert.deepEqual(mail.from, { name: 'KOC Việt', address: 'sender@example.test' });
  assert.equal(mail.to, 'koc@example.com');
  assert.equal(mail.text, '123456');
  assert.match(mail.html, /123456/);
});

test('auto: falls back to SMTP when Brevo cannot be reached', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('fetch failed'); });
  t.mock.method(console, 'warn', () => {});
  const smtp = mockSmtp(t);
  const result = await sendTransactionalEmail(smtpEnv, otpMail);
  assert.equal(result.provider, 'smtp');
  assert.equal(smtp.calls.length, 1);
});

test('auto: reports both errors without leaking the SMTP password when both fail', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ message: 'Key not found' }, { status: 401 }));
  t.mock.method(console, 'warn', () => {});
  mockSmtp(t, () => {
    const error: any = new Error('Invalid login');
    error.response = '535-5.7.8 Username and Password not accepted';
    throw error;
  });
  await assert.rejects(sendTransactionalEmail(smtpEnv, otpMail), (error: Error) => {
    assert.match(error.message, /Brevo từ chối email: Key not found/);
    assert.match(error.message, /SMTP không gửi được email: 535-5\.7\.8/);
    assert.doesNotMatch(error.message, /abcd|mnop/);
    return true;
  });
});

test('auto: keeps the Brevo error when SMTP is not configured', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ message: 'down' }, { status: 503 }));
  const smtp = mockSmtp(t);
  await assert.rejects(sendTransactionalEmail(env, otpMail), /^Error: Brevo từ chối email: down$/);
  assert.equal(smtp.factory.mock.callCount(), 0);
});

test('auto: reports incomplete SMTP config instead of silently skipping it', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ message: 'down' }, { status: 503 }));
  const smtp = mockSmtp(t);
  await assert.rejects(
    sendTransactionalEmail({ ...smtpEnv, SMTP_PASS: '' }, otpMail),
    /Brevo từ chối email: down; Thiếu cấu hình SMTP_HOST, SMTP_USER hoặc SMTP_PASS/,
  );
  assert.equal(smtp.factory.mock.callCount(), 0);
});

test('EMAIL_PROVIDER=smtp skips Brevo entirely and supports implicit TLS on 465', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => Response.json({ messageId: 'unexpected' }));
  const smtp = mockSmtp(t);
  const result = await sendTransactionalEmail(
    { ...smtpEnv, EMAIL_PROVIDER: 'smtp', SMTP_PORT: '465', SMTP_FROM_ADDRESS: 'alias@example.test', BREVO_API_KEY: '' },
    otpMail,
  );
  assert.equal(result.provider, 'smtp');
  assert.equal(fetchMock.mock.callCount(), 0);
  assert.equal(smtp.calls[0].options.secure, true);
  assert.equal(smtp.calls[0].options.requireTLS, false);
  assert.equal(smtp.calls[0].mail.from.address, 'alias@example.test');
});

test('EMAIL_PROVIDER=smtp fails clearly when SMTP is not configured', async (t) => {
  const smtp = mockSmtp(t);
  await assert.rejects(
    sendTransactionalEmail({ ...env, EMAIL_PROVIDER: 'smtp' }, otpMail),
    /Thiếu cấu hình SMTP_HOST, SMTP_USER hoặc SMTP_PASS/,
  );
  assert.equal(smtp.factory.mock.callCount(), 0);
});

test('EMAIL_PROVIDER=brevo never falls back to SMTP', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ message: 'down' }, { status: 503 }));
  const smtp = mockSmtp(t);
  await assert.rejects(sendTransactionalEmail({ ...smtpEnv, EMAIL_PROVIDER: 'brevo' }, otpMail), /Brevo từ chối email: down/);
  assert.equal(smtp.factory.mock.callCount(), 0);
});

test('rejects unknown EMAIL_PROVIDER and invalid SMTP_PORT before sending', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => Response.json({ messageId: 'unexpected' }));
  const smtp = mockSmtp(t);
  await assert.rejects(sendTransactionalEmail({ ...smtpEnv, EMAIL_PROVIDER: 'sendgrid' }, otpMail), /EMAIL_PROVIDER/);
  await assert.rejects(
    sendTransactionalEmail({ ...smtpEnv, EMAIL_PROVIDER: 'smtp', SMTP_PORT: '99999' }, otpMail),
    /SMTP_PORT không hợp lệ/,
  );
  assert.equal(fetchMock.mock.callCount(), 0);
  assert.equal(smtp.factory.mock.callCount(), 0);
});

test('aborts a hanging Brevo request after 5 seconds', async (t) => {
  let timeoutMs: number | undefined;
  t.mock.method(AbortSignal, 'timeout', (ms: number) => { timeoutMs = ms; return new AbortController().signal; });
  t.mock.method(globalThis, 'fetch', async () => Response.json({ messageId: 'brevo-ok' }));
  await sendTransactionalEmail(env, otpMail);
  assert.equal(timeoutMs, 5000);
});
