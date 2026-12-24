import assert from 'node:assert/strict';
import test from 'node:test';
import { route } from './routes.js';
import { signJwt } from './lib/jwt.js';

// Email delivery failures must not answer 502: Cloudflare replaces 502 bodies with
// its own page, so users only saw "Lỗi máy chủ (502)" instead of our message.
// All email traffic is mocked; nothing reaches Brevo or a real SMTP server.

const secret = 'email-otp-test-secret-at-least-32-bytes-long';
const existingEmail = 'existing@example.test';

class FakeDb {
  prepare(sql: string) {
    let values: any[] = [];
    const statement = {
      bind: (...bound: any[]) => { values = bound; return statement; },
      first: async () => {
        if (sql.includes('SELECT * FROM users WHERE id=?')) {
          return { id: 'koc-user', role: 'koc', status: 'active', session_version: 0, koc_id: 'koc-1', email: existingEmail };
        }
        if (sql.includes('SELECT email FROM kocs WHERE id=?')) return { email: existingEmail };
        if (/SELECT id FROM users WHERE email=\?/.test(sql)) return values[0] === existingEmail ? { id: 'koc-user' } : null;
        return null;
      },
      run: async () => ({ meta: { changes: 1 } }),
      all: async () => ({ results: [] }),
    };
    return statement;
  }
  async batch(statements: any[]) { return Promise.all(statements.map((s) => s.run())); }
}

function fakeKv() {
  const store = new Map<string, string>();
  return { get: async (k: string) => store.get(k) ?? null, put: async (k: string, v: string) => { store.set(k, v); }, delete: async (k: string) => { store.delete(k); } };
}

async function kocCookie() {
  const now = Math.floor(Date.now() / 1000);
  const token = await signJwt({
    iss: 'koc-viet', aud: 'koc-viet-web', sub: 'koc-user', role: 'koc', sv: 0,
    iat: now, exp: now + 300, jti: 'email-otp-test',
  }, secret);
  return `kv_session=${token}`;
}

async function post(path: string, body: any, cookie = '') {
  const url = new URL(`http://localhost${path}`);
  const env = {
    DB: new FakeDb(),
    KV: fakeKv(),
    JWT_SECRET: secret,
    NODE_ENV: 'production',
    BREVO_API_KEY: 'fake-brevo-key-for-tests-only-0123456789',
    EMAIL_FROM_ADDRESS: 'noreply@example.test',
  };
  const response = await route(new Request(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify(body),
  }), env as never, url);
  return { status: response.status, data: await response.json() };
}

const cases = [
  { name: 'KOC onboarding OTP', path: '/api/onboard/email-otp', body: { email: 'new-koc@example.test' } },
  { name: 'business registration OTP', path: '/api/business-register/email-otp', body: { email: 'new-biz@example.test' } },
  { name: 'forgot password OTP', path: '/api/forgot-password', body: { email: existingEmail } },
  { name: 'withdrawal OTP', path: '/api/otp', body: {}, auth: true },
];

for (const c of cases) {
  test(`${c.name}: answers 503 with a readable message when email delivery fails`, async (t) => {
    const fetchMock = t.mock.method(globalThis, 'fetch', async () => Response.json({ message: 'down' }, { status: 500 }));
    t.mock.method(console, 'error', () => {});
    const { status, data } = await post(c.path, c.body, c.auth ? await kocCookie() : '');
    assert.equal(status, 503);
    assert.match(String(data.error), /gửi/i);
    assert.doesNotMatch(String(data.error), /down|brevo/i);
    assert.equal(fetchMock.mock.callCount(), 1);
  });
}

test('withdrawal OTP still requires login', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => Response.json({ messageId: 'unexpected' }));
  const { status } = await post('/api/otp', {});
  assert.equal(status, 401);
  assert.equal(fetchMock.mock.callCount(), 0);
});

test('KOC onboarding OTP succeeds when email delivery works', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ messageId: 'ok' }));
  const { status, data } = await post('/api/onboard/email-otp', { email: 'another-koc@example.test' });
  assert.equal(status, 200);
  assert.equal(data.sent, true);
  assert.equal(data.devCode, undefined);
});
