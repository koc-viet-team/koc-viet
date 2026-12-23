import assert from 'node:assert/strict';
import test from 'node:test';
import ExcelJS from 'exceljs';
import {
  buildContractsZip,
  contractFileName,
  contractPrintDocument,
  contractsZipFilename,
  parseContractDateRange,
  type ContractRow,
} from './contractExport.js';
import { readZip } from './zipReader.testHelper.js';

const SIGNATURE = 'data:image/png;base64,iVBORw0KGgo=';
const signedHtml = (name: string) =>
  `<div class="contract-box"><p class="contract-title">HỢP ĐỒNG HỢP TÁC KOC/KOL — ĐÃ KÝ</p>` +
  `<div class="contract-scroll">Họ và tên: <b>${name}</b><img src="${SIGNATURE}" alt="Chữ ký KOC"></div></div>`;

const row = (over: Partial<ContractRow>): ContractRow => ({
  id: 'koc-1', name: 'Trần Thị Giả', tier: 'Micro', status: 'active',
  contract_hash: 'a'.repeat(64), contract_version: 'KOC-2026-02',
  contract_signed_at: 1_780_000_000, contract_html: signedHtml('Trần Thị Giả'), created_at: 1_780_000_000,
  ...over,
});

test('date range: inclusive Vietnam calendar days, optional ends, validation', () => {
  const r = parseContractDateRange('2026-12-01', '2026-12-31');
  assert.ok(!('error' in r));
  // 2026-12-01 00:00 +07:00 = 2026-11-30T17:00:00Z
  assert.equal(r.from, Date.UTC(2026, 10, 30, 17) / 1000);
  // to is exclusive: 2027-01-01 00:00 +07:00
  assert.equal(r.to, Date.UTC(2026, 11, 31, 17) / 1000);
  assert.equal(r.label, '20261201-20261231');

  const open = parseContractDateRange('', null);
  assert.deepEqual(open, { from: null, to: null, label: 'tat-ca' });
  const onlyTo = parseContractDateRange(undefined, '2026-01-31');
  assert.ok(!('error' in onlyTo) && onlyTo.from === null && onlyTo.label === 'dau-20260131');

  for (const [from, to] of [['2026-02-30', ''], ['2026/12/01', ''], ['', 'abc'], ["2026-01-01' OR 1=1", '']]) {
    assert.ok('error' in parseContractDateRange(from, to), `${from}|${to}`);
  }
  assert.ok('error' in parseContractDateRange('2026-12-31', '2026-12-01'));
  assert.ok(!('error' in parseContractDateRange('2026-12-01', '2026-12-01')), 'single day allowed');
});

test('file names: ASCII slug + id, unique per KOC, no path traversal', () => {
  assert.equal(contractFileName({ id: 'koc-1', name: 'Đặng Thị Ngọc Ánh' }), 'hop-dong/Dang-Thi-Ngoc-Anh_koc-1.html');
  assert.equal(contractFileName({ id: '../../etc', name: '../../passwd' }), 'hop-dong/passwd_etc.html');
  assert.equal(contractFileName({ id: 'x', name: null }), 'hop-dong/koc_x.html');
  const name = contractsZipFilename(Date.UTC(2026, 11, 22, 18) / 1000, { from: null, to: null, label: 'tat-ca' });
  assert.equal(name, 'koc-viet-hop-dong_tat-ca_xuat-20261223.zip', 'export date in Vietnam time');
});

test('print document keeps the signed contract and locks down KOC-supplied HTML', () => {
  const doc = contractPrintDocument(row({
    contract_html: signedHtml('A') +
      '<script>alert(1)</script><meta http-equiv="refresh" content="0;url=http://evil.test">' +
      '<BASE href="http://evil.test/"><img src="http://169.254.169.254/latest/meta-data">',
  }));
  assert.match(doc, /<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:;/);
  assert.ok(doc.includes(SIGNATURE), 'signature image kept');
  assert.ok(doc.includes('HỢP ĐỒNG HỢP TÁC KOC/KOL — ĐÃ KÝ'));
  assert.ok(doc.includes('a'.repeat(64)), 'hash printed for verification');
  assert.equal(/http-equiv="refresh"/i.test(doc), false, 'meta refresh removed');
  assert.equal(/<base/i.test(doc), false, 'base tag removed');
  // Scripts and remote images stay inert under the CSP (no script-src, img-src data: only).
  assert.equal(/script-src/.test(doc), false);
  const escaped = contractPrintDocument(row({ id: '<x>', name: '<img src=x onerror=alert(1)>' }));
  assert.ok(escaped.includes('Mã KOC: &lt;x&gt;'));
  assert.ok(escaped.includes('<title>Hợp đồng KOC - &lt;img src=x onerror=alert(1)&gt;</title>'));
});

test('zip: guide, index workbook, one html per signed contract, legacy rows listed', async () => {
  const rows = [
    row({}),
    row({ id: 'koc-2', name: '=HYPERLINK("http://evil.test")', contract_html: signedHtml('B'), status: 'locked' }),
    row({ id: 'koc-old', name: 'Lê Văn Cũ', contract_html: null, contract_version: null, contract_signed_at: null }),
  ];
  const files = readZip(await buildContractsZip(rows));
  assert.deepEqual([...files.keys()].sort(), [
    'HUONG-DAN.txt',
    'danh-sach-hop-dong.xlsx',
    'hop-dong/HYPERLINK-http-evil-test_koc-2.html',
    'hop-dong/Tran-Thi-Gia_koc-1.html',
  ]);
  assert.ok(files.get('hop-dong/Tran-Thi-Gia_koc-1.html')!.toString('utf8').includes('Họ và tên: <b>Trần Thị Giả</b>'));
  assert.match(files.get('HUONG-DAN.txt')!.toString('utf8'), /Lưu dưới dạng PDF/);

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(files.get('danh-sach-hop-dong.xlsx') as any);
  const sheet = workbook.getWorksheet('Hợp đồng KOC')!;
  const values: unknown[][] = [];
  sheet.eachRow(r => { values.push((r.values as unknown[]).slice(1)); });
  assert.equal(values.length, 4);
  assert.equal(values[0][6], 'SHA-256');
  assert.equal(values[1][3], 'Đang hoạt động');
  assert.equal(values[2][1], '=HYPERLINK("http://evil.test")', 'name stored as plain text, not a formula');
  assert.equal(values[2][3], 'Đã khóa');
  assert.equal(values[3][7], 'Hồ sơ cũ chưa lưu bản hợp đồng và chữ ký đầy đủ');
  assert.ok(values[1][5] instanceof Date, 'signed time is a real date cell');
});

test('zip: empty selection still produces guide + header-only index', async () => {
  const files = readZip(await buildContractsZip([]));
  assert.deepEqual([...files.keys()].sort(), ['HUONG-DAN.txt', 'danh-sach-hop-dong.xlsx']);
});
