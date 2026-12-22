import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import ExcelJS from 'exceljs';
import { PostgresD1Adapter } from '../../database/d1-adapter.js';
import { route } from './routes.js';
import { signJwt } from './lib/jwt.js';
import { XLSX_CONTENT_TYPE } from './lib/kocExport.js';
import { migrate, now } from './db.js';

// TEST_DATABASE_URL must point to a local disposable PostgreSQL database.
// The test owns a fresh schema (dropped afterwards); every person is fake.
const SECRET = 'koc-export-test-secret-at-least-32-bytes';

test('admin KOC Excel export: admin only, filters, no sensitive columns, audited', {
  skip: !process.env.TEST_DATABASE_URL,
}, async () => {
  const url = new URL(process.env.TEST_DATABASE_URL!);
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname));
  const schema = `test_koc_export_${randomUUID().replaceAll('-', '')}`;
  const control = new pg.Pool({ connectionString: url.href });
  await control.query(`CREATE SCHEMA ${schema}`);
  const pool = new pg.Pool({ connectionString: url.href, options: `-c search_path=${schema}`, max: 6 });
  const env = { DB: new PostgresD1Adapter(pool), JWT_SECRET: SECRET, KV: { get: async () => null, put: async () => {} } };
  const originalWarn = console.warn;
  console.warn = () => {};
  try {
    await migrate(env);
    const ts = now();
    for (const [id, role, kocId, businessId, partnerId] of [
      ['u-admin', 'admin', null, null, null],
      ['u-koc', 'koc', 'koc-a', null, null],
      ['u-biz', 'business', null, 'biz-1', null],
      ['u-partner', 'partner', null, null, 'p-1'],
    ]) {
      await pool.query(
        `INSERT INTO users (id,email,password,role,name,koc_id,business_id,partner_id,status,created_at,updated_at)
         VALUES ($1,$2,'x',$3,$4,$5,$6,$7,'active',$8,$8)`,
        [id, `${id}@example.test`, role, `Người Giả ${id}`, kocId, businessId, partnerId, ts],
      );
    }
    await pool.query(
      `INSERT INTO kocs (id,name,phone,email,tier,province,status,categories,socials,followers,
         completed_bookings,rating,reviews_count,bank_name,bank_account,bank_owner,created_at) VALUES
       ('koc-a','Trần Thị Giả','0900000001','a@example.test','Micro','Hà Nội','active',
        '["Thời trang"]','[{"platform":"TikTok","handle":"@gia.a"}]',15000,4,4.5,2,
        'NH Giả','999000111222','TRAN THI GIA',$1),
       ('koc-b','=HYPERLINK("http://evil.test")','0900000002','b@example.test','Nano','Huế','locked',
        '[]','[]',2000,0,0,0,NULL,NULL,NULL,$1 + 1),
       ('koc-c','Lê Văn Giả','0900000003','c@example.test','Nano','Đà Nẵng','active',
        '["Ẩm thực"]','[]',3000,1,5,1,NULL,NULL,NULL,$1 + 2)`,
      [ts - 100],
    );
    await pool.query(
      `INSERT INTO koc_prices (id,koc_id,category,price) VALUES
       ('pr-1','koc-a','Thời trang',2000000), ('pr-2','koc-c','Ẩm thực',800000)`,
    );

    const cookies: Record<string, string> = {};
    for (const [id, role] of [['u-admin', 'admin'], ['u-koc', 'koc'], ['u-biz', 'business'], ['u-partner', 'partner']]) {
      cookies[id] = `kv_session=${await signJwt({ iss: 'koc-viet', aud: 'koc-viet-web', sub: id, role, sv: 0, iat: ts, exp: ts + 3600 }, SECRET)}`;
    }
    const call = async (query: string, user?: string) => {
      const request = new Request(`http://localhost/api/admin/kocs/export${query}`, {
        headers: user ? { cookie: cookies[user] } : {},
      });
      return route(request, env, new URL(request.url));
    };
    // Parse the workbook exactly as Excel would receive it (Express sends arrayBuffer()).
    const rows = async (response: Response) => {
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(await response.arrayBuffer() as any);
      const sheet = workbook.getWorksheet('Danh sách KOC')!;
      const out: unknown[][] = [];
      sheet.eachRow(row => { out.push((row.values as unknown[]).slice(1)); });
      return out;
    };
    const ids = async (query: string) => (await rows(await call(query, 'u-admin'))).slice(1).map(row => row[0]);

    // --- auth & roles ---
    assert.equal((await call('')).status, 401);
    for (const user of ['u-koc', 'u-biz', 'u-partner']) {
      const response = await call('', user);
      assert.equal(response.status, 403, user);
      assert.notEqual(response.headers.get('content-type'), XLSX_CONTENT_TYPE);
    }

    // --- admin: all KOCs, newest first, as a downloadable .xlsx ---
    const response = await call('', 'u-admin');
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), XLSX_CONTENT_TYPE);
    assert.match(response.headers.get('content-disposition') || '', /^attachment; filename="koc-viet-kocs-\d{8}\.xlsx"$/);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const all = await rows(response);
    const [header, ...data] = all;
    assert.equal(data.length, 3);
    assert.ok(header.includes('Giá Thời trang') && header.includes('Giá Ẩm thực'));
    const text = JSON.stringify(all);
    for (const secret of ['999000111222', 'NH Giả', 'TRAN THI GIA']) {
      assert.equal(text.includes(secret), false, `bank detail leaked: ${secret}`);
    }
    assert.deepEqual(data.map(row => row[0]), ['koc-c', 'koc-b', 'koc-a']);
    assert.equal(data[1][1], '=HYPERLINK("http://evil.test")', 'stored as plain text');
    const at = (name: string) => header.indexOf(name);
    assert.equal(data[2][at('Giá Thời trang')], 2000000);
    assert.equal(data[2][at('Email')], 'a@example.test');
    assert.equal(data[2][at('Số điện thoại')], '0900000001');

    // --- same filters as the list ---
    assert.deepEqual(await ids('?status=locked'), ['koc-b']);
    assert.deepEqual(await ids('?searchBy=phone&search=0900000003'), ['koc-c']);
    assert.deepEqual(await ids('?search=tran thi'), ['koc-a']);
    assert.deepEqual(await ids('?status=rejected'), [], 'header only when nothing matches');

    // --- audited, without the search text itself ---
    const audits = (await pool.query(
      `SELECT actor, detail FROM audit_log WHERE action='koc.export' ORDER BY created_at, detail`,
    )).rows;
    assert.equal(audits.length, 5);
    assert.ok(audits.every(row => row.actor === 'u-admin'));
    assert.ok(audits.some(row => row.detail === 'rows=1;status=all;search=phone'));
    assert.equal(audits.some(row => row.detail.includes('0900000003')), false);

    // The paginated list still applies the shared filter.
    const listRequest = new Request('http://localhost/api/admin/kocs?status=active', { headers: { cookie: cookies['u-admin'] } });
    const list = await (await route(listRequest, env, new URL(listRequest.url))).json() as any;
    assert.deepEqual(list.kocs.map((k: any) => k.id), ['koc-c', 'koc-a']);
  } finally {
    console.warn = originalWarn;
    await pool.end();
    await control.query(`DROP SCHEMA ${schema} CASCADE`);
    await control.end();
  }
});
