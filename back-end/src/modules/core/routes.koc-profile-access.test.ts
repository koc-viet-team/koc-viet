import assert from 'node:assert/strict'
import test from 'node:test'
import { route } from './routes.js'
import { signJwt } from './lib/jwt.js'

// Hồ sơ chi tiết KOC (/api/koc/:id) chỉ dành cho doanh nghiệp đã đăng nhập và admin.
// Khách chỉ được thấy thẻ ở trang Khám phá (/api/kocs).

const SECRET = 'koc-profile-access-test-secret-at-least-32-bytes'
const KOC_ID = '4b01aad8-3b76-4fc6-9362-72cdfaf8f57b'

function fakeDatabase(kocStatus: string, role: string | null) {
  const calls: string[] = []
  const database = {
    prepare(sql: string) {
      calls.push(sql)
      const statement = {
        bind() { return statement },
        async first(column?: string) {
          if (sql.includes('SELECT * FROM users WHERE id=?'))
            return role ? {id:'user-test',role,status:'active',session_version:0} : null
          if (sql.includes('SELECT * FROM kocs WHERE id=?')) return {
            id:KOC_ID,name:'KOC Thử Nghiệm',tier:'Micro',province:'Hà Nội',status:kocStatus,
            followers:5000,categories:'["Mỹ phẩm"]',socials:'[]',accepting:'{}',
          }
          if (sql.includes('COUNT(*)')) return column ? 0 : {c:0}
          return null
        },
        async all() { return {results:[]} },
        async run() { return {success:true} },
      }
      return statement
    },
  }
  return {database, calls}
}

async function getProfile(role: string | null, kocStatus = 'active') {
  const {database, calls} = fakeDatabase(kocStatus, role)
  const headers: Record<string,string> = {}
  if (role) {
    const now = Math.floor(Date.now()/1000)
    const token = await signJwt({iss:'koc-viet',aud:'koc-viet-web',sub:'user-test',role,sv:0,iat:now,exp:now+300,jti:'profile-access-test'},SECRET)
    headers.Cookie = `kv_session=${token}`
  }
  const request = new Request(`http://localhost/api/koc/${KOC_ID}`,{headers})
  const response = await route(request,{DB:database,JWT_SECRET:SECRET} as never,new URL(request.url))
  const profileDataRead = calls.some(sql => /FROM koc_prices|FROM bookings/.test(sql))
  return {status:response.status, body:await response.json(), profileDataRead}
}

test('guest cannot open a KOC profile and no profile data is read', async () => {
  const r = await getProfile(null)
  assert.equal(r.status,401)
  assert.equal(r.body.koc,undefined)
  assert.equal(r.profileDataRead,false)
})

test('KOC and partner accounts cannot open another KOC profile', async () => {
  for (const role of ['koc','partner']) {
    const r = await getProfile(role)
    assert.equal(r.status,403,role)
    assert.equal(r.body.koc,undefined,role)
    assert.equal(r.profileDataRead,false,role)
  }
})

test('signed-in business can open an active KOC profile', async () => {
  const r = await getProfile('business')
  assert.equal(r.status,200)
  assert.equal(r.body.koc.id,KOC_ID)
  assert.ok(Array.isArray(r.body.koc.prices))
})

test('business cannot open a KOC that is not active', async () => {
  for (const status of ['pending','rejected','locked']) {
    const r = await getProfile('business',status)
    assert.equal(r.status,404,status)
    assert.equal(r.body.koc,undefined,status)
  }
})

test('admin can open any KOC profile, including pending ones', async () => {
  const r = await getProfile('admin','pending')
  assert.equal(r.status,200)
  assert.equal(r.body.koc.id,KOC_ID)
})

test('public explore list stays open to guests', async () => {
  const {database} = fakeDatabase('active',null)
  const request = new Request('http://localhost/api/kocs')
  const response = await route(request,{DB:database,JWT_SECRET:SECRET} as never,new URL(request.url))
  assert.equal(response.status,200)
})
