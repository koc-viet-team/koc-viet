import assert from 'node:assert/strict'
import test from 'node:test'
import { signJwt } from './lib/jwt.js'
import { route } from './routes.js'

const SECRET = 'demo-payment-test-secret-at-least-32-bytes'

class DemoPaymentTestDb {
  constructor(private email: string) {}
  writes: string[] = []
  prepare(sql: string) {
    const db = this
    const statement = {
      bind() { return statement },
      async first() {
        if (sql.includes('SELECT * FROM users WHERE id=?')) return {
          id: 'business-user', role: 'business', business_id: 'business-1',
          email: db.email, status: 'active', session_version: 0,
        }
        // No booking exists: a request that passes the demo gate stops at 404.
        return null
      },
      async all() { return { results: [] } },
      async run() { db.writes.push(sql); return { meta: { changes: 1 } } },
    }
    return statement
  }
  async batch(statements: Array<{ run: () => Promise<unknown> }>) {
    return Promise.all(statements.map(statement => statement.run()))
  }
}

async function demoPaid(origin: string, email: string, env: Record<string, string> = {}) {
  const db = new DemoPaymentTestDb(email)
  const timestamp = Math.floor(Date.now() / 1000)
  const token = await signJwt({
    iss: 'koc-viet', aud: 'koc-viet-web', sub: 'business-user', role: 'business',
    sv: 0, iat: timestamp, exp: timestamp + 300, jti: 'demo-payment-test',
  }, SECRET)
  const request = new Request(`${origin}/api/booking/payment/demo-paid`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: `kv_session=${token}` },
    body: JSON.stringify({ booking_id: 'booking-1' }),
  })
  const response = await route(request, { DB: db, JWT_SECRET: SECRET, ...env } as never, new URL(request.url))
  return { response, db }
}

test('demo payment is refused on production for the legacy demo business email', async () => {
  const { response, db } = await demoPaid('https://kocviet.com', 'business@demo.vn')
  assert.equal(response.status, 403)
  assert.match((await response.json()).error, /không được bật/)
  assert.ok(!db.writes.some(sql => /payment_requests|bookings/.test(sql)))
})

test('demo payment is refused on production for any other business', async () => {
  const { response } = await demoPaid('https://kocviet.com', 'shop@example.com')
  assert.equal(response.status, 403)
})

test('demo payment gate opens when DEMO_PAYMENT_ENABLED is true', async () => {
  const { response } = await demoPaid('https://kocviet.com', 'shop@example.com', { DEMO_PAYMENT_ENABLED: 'true' })
  assert.equal(response.status, 404)
})

test('demo payment gate stays open on localhost for development', async () => {
  const { response } = await demoPaid('http://localhost:3000', 'shop@example.com')
  assert.equal(response.status, 404)
})
