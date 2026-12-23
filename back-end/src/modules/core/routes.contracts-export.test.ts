import assert from 'node:assert/strict';
import test from 'node:test';
import { signJwt } from './lib/jwt.js';
import { route } from './routes.js';
import { ZIP_CONTENT_TYPE } from './lib/contractExport.js';
import { readZip } from './lib/zipReader.testHelper.js';

// Every person and contract here is fake.
const SECRET = 'contracts-export-test-secret-at-least-32-bytes';
const DEC_10 = Date.UTC(2026, 11, 10, 3) / 1000; // 10/12/2026 10:00 VN
const NOV_05 = Date.UTC(2026, 10, 5, 3) / 1000; //  05/11/2026 10:00 VN

const USERS: Record<string, Record<string, unknown>> = {
  'u-admin': { id: 'u-admin', role: 'admin', status: 'active', session_version: 0 },
  'u-koc': { id: 'u-koc', role: 'koc', koc_id: 'koc-a', status: 'active', session_version: 0 },
  'u-biz': { id: 'u-biz', role: 'business', business_id: 'biz-1', status: 'active', session_version: 0 },
  'u-partner': { id: 'u-partner', role: 'partner', partner_id: 'p-1', status: 'active', session_version: 0 },
};

type Contract = { id: string; name: string; contract_html: string | null; contract_signed_at: number | null; created_at: number };

class ContractsTestDb {
  contracts: Contract[] = [
    { id: 'koc-a', name: 'Trần Thị Giả', contract_html: '<div>HĐ A — CCCD 000000000001</div>', contract_signed_at: DEC_10, created_at: DEC_10 },
    { id: 'koc-b', name: 'Lê Văn Giả', contract_html: '<div>HĐ B</div>', contract_signed_at: NOV_05, created_at: NOV_05 },
    { id: 'koc-old', name: 'Phạm Cũ', contract_html: null, contract_signed_at: null, created_at: NOV_05 },
  ];
  audits: unknown[][] = [];
  failAudit = false;
  sizeOverride: { c: number; bytes: number } | null = null;
  contractQueries = 0;

  private filter(sql: string, values: unknown[]) {
    let i = 0;
    const from = sql.includes(') >= ?') ? Number(values[i++]) : null;
    const to = sql.includes(') < ?') ? Number(values[i++]) : null;
    return this.contracts.filter(c => {
      const at = c.contract_signed_at ?? c.created_at;
      return (from === null || at >= from) && (to === null || at < to);
    });
  }

  prepare(sql: string) {
    let values: unknown[] = [];
    const db = this;
    const statement = {
      bind(...args: unknown[]) { values = args; return statement; },
      async first() {
        if (sql.includes('FROM users WHERE id=?')) return USERS[String(values[0])] ?? null;
        if (sql.includes('SUM(LENGTH(contract_html))')) {
          db.contractQueries++;
          const rows = db.filter(sql, values);
          return db.sizeOverride ?? { c: rows.length, bytes: rows.reduce((n, r) => n + (r.contract_html?.length ?? 0), 0) };
        }
        return null;
      },
      async all() {
        if (sql.includes('contract_html') && sql.includes('FROM kocs')) {
          db.contractQueries++;
          const rows = db.filter(sql, values)
            .sort((a, b) => (b.contract_signed_at ?? b.created_at) - (a.contract_signed_at ?? a.created_at));
          return {
            results: rows.map(r => ({
              ...r, tier: 'Nano', status: 'active', contract_hash: `hash-${r.id}`,
              contract_version: r.contract_html ? 'KOC-2026-02' : null,
            })),
          };
        }
        return { results: [] };
      },
      async run() {
        if (sql.includes('INSERT INTO audit_log')) {
          if (db.failAudit) throw new Error('database unavailable');
          db.audits.push(values);
          return { meta: { changes: 1 } };
        }
        throw new Error(`Unexpected write: ${sql}`);
      },
    };
    return statement;
  }
  async batch(statements: Array<{ run: () => Promise<unknown> }>) {
    return Promise.all(statements.map(s => s.run()));
  }
}

async function call(db: ContractsTestDb, query = '', user?: string) {
  const ts = Math.floor(Date.now() / 1000);
  const headers: Record<string, string> = {};
  if (user) {
    const role = String(USERS[user].role);
    headers.cookie = `kv_session=${await signJwt({ iss: 'koc-viet', aud: 'koc-viet-web', sub: user, role, sv: 0, iat: ts, exp: ts + 300 }, SECRET)}`;
  }
  const request = new Request(`http://localhost/api/admin/contracts/export${query}`, { headers });
  return route(request, { DB: db, JWT_SECRET: SECRET } as never, new URL(request.url));
}

test('contracts export: only admin; others never reach contract data or get a zip', async () => {
  const db = new ContractsTestDb();
  assert.equal((await call(db)).status, 401);
  for (const user of ['u-koc', 'u-biz', 'u-partner']) {
    const response = await call(db, '', user);
    assert.equal(response.status, 403, user);
    assert.notEqual(response.headers.get('content-type'), ZIP_CONTENT_TYPE);
  }
  assert.equal(db.contractQueries, 0, 'no contract query for non-admins');
  assert.equal(db.audits.length, 0);
});

test('contracts export: admin gets a zip of all signed contracts and the download is audited', async () => {
  const db = new ContractsTestDb();
  const response = await call(db, '', 'u-admin');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), ZIP_CONTENT_TYPE);
  assert.match(response.headers.get('content-disposition') || '', /^attachment; filename="koc-viet-hop-dong_tat-ca_xuat-\d{8}\.zip"$/);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const files = readZip(Buffer.from(await response.arrayBuffer()));
  assert.deepEqual([...files.keys()].sort(), [
    'HUONG-DAN.txt', 'danh-sach-hop-dong.xlsx',
    'hop-dong/Le-Van-Gia_koc-b.html', 'hop-dong/Tran-Thi-Gia_koc-a.html',
  ]);
  assert.ok(files.get('hop-dong/Tran-Thi-Gia_koc-a.html')!.toString('utf8').includes('CCCD 000000000001'), 'not masked, as decided');

  assert.equal(db.audits.length, 1);
  const [, actor, action, , detail, createdAt] = db.audits[0];
  assert.equal(actor, 'u-admin');
  assert.equal(action, 'contracts.export');
  assert.equal(detail, 'count=3;signed=2;range=tat-ca');
  assert.ok(Math.abs(Number(createdAt) - Date.now() / 1000) < 60, 'logged with the download time');
  assert.equal(String(detail).includes('Trần'), false, 'no personal data in the log');
});

test('contracts export: date range filters by signed day (Vietnam time), inclusive', async () => {
  const db = new ContractsTestDb();
  const dec = readZip(Buffer.from(await (await call(db, '?from=2026-12-01&to=2026-12-31', 'u-admin')).arrayBuffer()));
  assert.deepEqual([...dec.keys()].filter(n => n.startsWith('hop-dong/')), ['hop-dong/Tran-Thi-Gia_koc-a.html']);

  const nov = await call(db, '?from=2026-11-05&to=2026-11-05', 'u-admin');
  assert.match(nov.headers.get('content-disposition') || '', /hop-dong_20261105-20261105_xuat-/);
  const novFiles = readZip(Buffer.from(await nov.arrayBuffer()));
  assert.deepEqual([...novFiles.keys()].filter(n => n.startsWith('hop-dong/')), ['hop-dong/Le-Van-Gia_koc-b.html']);

  const empty = await call(db, '?from=2025-01-01&to=2025-01-31', 'u-admin');
  assert.equal(empty.status, 200, 'empty range still downloads guide + index');
  assert.deepEqual(db.audits.map(a => a[4]), [
    'count=1;signed=1;range=20261201-20261231',
    'count=2;signed=1;range=20261105-20261105',
    'count=0;signed=0;range=20250101-20250131',
  ]);
});

test('contracts export: invalid range and oversized selection are rejected before any file', async () => {
  const db = new ContractsTestDb();
  for (const query of ['?from=2026-13-01', '?to=hom-nay', '?from=2026-12-31&to=2026-12-01', "?from=2026-01-01'--"]) {
    const response = await call(db, query, 'u-admin');
    assert.equal(response.status, 400, query);
  }
  db.sizeOverride = { c: 2001, bytes: 10 };
  const tooMany = await call(db, '', 'u-admin');
  assert.equal(tooMany.status, 413);
  assert.match((await tooMany.json() as any).error, /chọn khoảng ngắn hơn/);
  db.sizeOverride = { c: 10, bytes: 300 * 1024 * 1024 };
  assert.equal((await call(db, '', 'u-admin')).status, 413);
  assert.equal(db.audits.length, 0);
});

test('contracts export: if the audit log cannot be written, no file is returned', async () => {
  const db = new ContractsTestDb();
  db.failAudit = true;
  const originalError = console.error;
  console.error = () => {};
  try {
    const response = await call(db, '', 'u-admin');
    assert.equal(response.status, 503);
    assert.notEqual(response.headers.get('content-type'), ZIP_CONTENT_TYPE);
    assert.match((await response.json() as any).error, /Không ghi được nhật ký/);
  } finally {
    console.error = originalError;
  }
});
