import assert from 'node:assert/strict'
import test from 'node:test'
import { verifyPassword } from './password.js'
import { replaceAdmin, type ReplaceAdminDb, type ReplaceAdminInput } from './replaceAdmin.js'

type Row = Record<string, unknown>
interface State { users: Row[]; notifications: Row[]; audit: Row[] }

// In-memory stand-in for the Postgres adapter. Only the statements replaceAdmin is
// allowed to run are understood; anything else (e.g. push_subscriptions) fails the test.
class MemoryDb implements ReplaceAdminDb {
  constructor(public state: State) {}
  prepare(sql: string) {
    const db = this
    let values: unknown[] = []
    const statement = {
      bind(...args: unknown[]) { values = args; return statement },
      async first() {
        if (/^SELECT id,role FROM users WHERE email=\?/.test(sql))
          return db.state.users.find(u => u.email === values[0]) ?? null
        throw new Error(`Unexpected query: ${sql}`)
      },
      async run() {
        if (sql.includes('INSERT INTO users')) {
          const [id, email, password, name, created_at, updated_at] = values
          if (db.state.users.some(u => u.email === email)) throw new Error('duplicate email')
          db.state.users.push({ id, email, password, role: 'admin', name, status: 'active',
            session_version: 0, must_change_password: 0, created_at, updated_at })
          return { meta: { changes: 1 } }
        }
        if (sql.startsWith('UPDATE notifications SET user_id=? WHERE user_id=?')) {
          const hits = db.state.notifications.filter(n => n.user_id === values[1])
          hits.forEach(n => { n.user_id = values[0] })
          return { meta: { changes: hits.length } }
        }
        if (sql.startsWith('INSERT INTO audit_log')) {
          const [id, actor, action, ref, detail, created_at] = values
          db.state.audit.push({ id, actor, action, ref, detail, created_at })
          return { meta: { changes: 1 } }
        }
        throw new Error(`Unexpected write: ${sql}`)
      },
    }
    return statement
  }
  async transaction<T>(work: (db: ReplaceAdminDb) => Promise<T>): Promise<T> {
    const snapshot = structuredClone(this.state)
    try { return await work(this) } catch (error) { this.state = snapshot; throw error }
  }
}

const OLD_ADMIN = { id: 'old-admin', email: 'old-admin@example.test', password: 'old-hash', role: 'admin',
  name: 'Quản trị cũ', status: 'active', session_version: 3 }

function freshDb() {
  return new MemoryDb({
    users: [
      { ...OLD_ADMIN },
      { id: 'biz-1', email: 'shop@example.test', password: 'x', role: 'business', name: 'Shop', status: 'active' },
    ],
    notifications: [
      { id: 'n1', user_id: 'old-admin' }, { id: 'n2', user_id: 'old-admin' }, { id: 'n3', user_id: 'biz-1' },
    ],
    audit: [{ id: 'a1', actor: 'old-admin', action: 'booking.approve' }],
  })
}

const STRONG = 'Mat-khau-Admin-2026!'
function input(overrides: Partial<ReplaceAdminInput> = {}): ReplaceAdminInput {
  return { oldAdminEmail: 'Old-Admin@example.test ', newAdminEmail: 'new-admin@example.test',
    newAdminName: 'Quản trị viên', newAdminPassword: STRONG, apply: true, ...overrides }
}
let seq = 0
const ids = () => `id-${++seq}`
const clock = () => 1_800_000_000

test('dry run reports what would change and writes nothing', async () => {
  const db = freshDb()
  const before = structuredClone(db.state)
  const result = await replaceAdmin(db, input({ apply: false }), clock, ids)
  assert.equal(result.applied, false)
  assert.equal(result.newAdminCreated, true)
  assert.equal(result.notificationsMoved, 2)
  assert.deepEqual(db.state, before)
})

test('apply creates an active admin, moves only the old admin notifications, keeps history', async () => {
  const db = freshDb()
  const result = await replaceAdmin(db, input(), clock, ids)
  const admin = db.state.users.find(u => u.email === 'new-admin@example.test')!
  assert.equal(result.applied, true)
  assert.equal(admin.id, result.newAdminId)
  assert.equal(admin.role, 'admin')
  assert.equal(admin.status, 'active')
  assert.equal(admin.name, 'Quản trị viên')
  assert.notEqual(admin.password, STRONG)
  assert.equal(await verifyPassword(STRONG, String(admin.password)), true)
  assert.deepEqual(db.state.notifications.map(n => n.user_id), [result.newAdminId, result.newAdminId, 'biz-1'])
  // Old admin row and earlier audit history are untouched.
  assert.deepEqual(db.state.users.find(u => u.id === 'old-admin'), OLD_ADMIN)
  assert.deepEqual(db.state.audit[0], { id: 'a1', actor: 'old-admin', action: 'booking.approve' })
  assert.equal(db.state.audit[1].action, 'admin.replace')
  assert.equal(db.state.audit[1].ref, result.newAdminId)
  assert.ok(!String(db.state.audit[1].detail).includes(STRONG))
})

test('re-running is idempotent: no second admin, password kept, late notifications moved', async () => {
  const db = freshDb()
  const first = await replaceAdmin(db, input(), clock, ids)
  const hash = db.state.users.find(u => u.id === first.newAdminId)!.password
  db.state.notifications.push({ id: 'n4', user_id: 'old-admin' })
  const second = await replaceAdmin(db, input({ newAdminPassword: 'Mot-mat-khau-khac-2026' }), clock, ids)
  assert.equal(second.newAdminId, first.newAdminId)
  assert.equal(second.newAdminCreated, false)
  assert.equal(second.notificationsMoved, 1)
  assert.equal(db.state.users.filter(u => u.role === 'admin').length, 2)
  assert.equal(db.state.users.find(u => u.id === first.newAdminId)!.password, hash)
})

const rejected: Array<[string, Partial<ReplaceAdminInput>, RegExp]> = [
  ['missing old admin', { oldAdminEmail: 'nobody@example.test' }, /Không tìm thấy admin cũ/],
  ['old account is not admin', { oldAdminEmail: 'shop@example.test' }, /không phải admin/],
  ['new email owned by a business', { newAdminEmail: 'shop@example.test' }, /không phải admin/],
  ['same email for old and new', { newAdminEmail: 'old-admin@example.test' }, /phải khác/],
  ['password shorter than 14', { newAdminPassword: 'Ngan-2026!' }, /ít nhất 14/],
  ['empty password', { newAdminPassword: '' }, /ít nhất 8/],
  ['reserved demo name', { newAdminName: 'Admin NetViet' }, /trùng tên tài khoản demo/],
  ['invalid new email', { newAdminEmail: 'khong-phai-email' }, /NEW_ADMIN_EMAIL/],
]
for (const [label, overrides, message] of rejected) {
  test(`rejects ${label} without writing`, async () => {
    const db = freshDb()
    const before = structuredClone(db.state)
    await assert.rejects(replaceAdmin(db, input(overrides), clock, ids), message)
    assert.deepEqual(db.state, before)
  })
}
