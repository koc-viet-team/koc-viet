import assert from 'node:assert/strict';
import test from 'node:test';
import ExcelJS from 'exceljs';
import { buildKocWorkbook, kocExportFilename, vietnamWallClock, type ExportKoc } from './kocExport.js';

// All people below are fake.
function koc(extra: Partial<ExportKoc> = {}): ExportKoc {
  return {
    id: 'koc-1', name: 'Nguyễn Văn Giả', status: 'active', tier: 'Micro',
    categories: ['Thời trang', 'Mỹ phẩm'], province: 'Hà Nội',
    socials: [{ platform: 'TikTok', handle: '@gia.koc', followers: 12000 }, { platform: 'Facebook', handle: '' }],
    followers: '12000', followers_verified: true, created_at: 1_766_400_000,
    completed_bookings: '3', rating: '4.67', reviews_count: 2,
    email: 'gia@example.test', phone: '0912 000 111', ...extra,
  };
}

async function readSheet(buffer: Buffer) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as any);
  const sheet = workbook.getWorksheet('Danh sách KOC');
  assert.ok(sheet, 'sheet "Danh sách KOC"');
  const headers = (sheet.getRow(1).values as unknown[]).slice(1) as string[];
  const col = (name: string) => {
    const index = headers.indexOf(name);
    assert.ok(index >= 0, `column ${name}`);
    return index + 1;
  };
  return { sheet, headers, col };
}

test('dates use Vietnam wall-clock time and the file is named by Vietnam day', () => {
  assert.equal(vietnamWallClock(1_766_400_000)?.toISOString(), '2025-12-22T17:40:00.000Z');
  assert.equal(vietnamWallClock(0), null);
  assert.equal(vietnamWallClock('abc'), null);
  // 23:30 UTC is already the next day in Vietnam.
  assert.equal(kocExportFilename(Date.UTC(2026, 11, 21, 23, 30) / 1000), 'koc-viet-kocs-20261222.xlsx');
});

test('workbook has a styled, frozen, filterable header and readable column widths', async () => {
  const { sheet, headers } = await readSheet(await buildKocWorkbook([koc()], []));
  assert.equal(headers[0], 'Mã KOC');
  const first = sheet.getRow(1).getCell(1);
  assert.equal(first.font?.bold, true);
  assert.equal((first.fill as any)?.fgColor?.argb, 'FFEE4D2D');
  assert.equal(first.font?.color?.argb, 'FFFFFFFF');
  assert.deepEqual(
    { state: sheet.views[0]?.state, xSplit: (sheet.views[0] as any)?.xSplit, ySplit: (sheet.views[0] as any)?.ySplit },
    { state: 'frozen', xSplit: 2, ySplit: 1 },
  );
  assert.ok(sheet.autoFilter, 'header has filter buttons');
  for (let i = 1; i <= headers.length; i++) {
    const width = sheet.getColumn(i).width ?? 0;
    assert.ok(width >= 10 && width <= 45, `column ${headers[i - 1]} width ${width}`);
  }
});

test('cells keep real types: numbers formatted, phone as text, dates as dates', async () => {
  const buffer = await buildKocWorkbook(
    [koc(), koc({ id: 'koc-2', name: '=HYPERLINK("http://evil.test")', status: 'locked', categories: [], socials: '[]', phone: null, email: null, followers_verified: false, rating: null })],
    [
      { koc_id: 'koc-1', category: 'Thời trang', price: '2000000' },
      { koc_id: 'koc-1', category: 'Mỹ phẩm', price: 1500000 },
      { koc_id: 'koc-2', category: 'Ẩm thực', price: 900000 },
    ],
  );
  const { sheet, headers, col } = await readSheet(buffer);
  assert.deepEqual(headers, [
    'Mã KOC', 'Tên KOC', 'Trạng thái', 'Hạng', 'Ngành hàng', 'Tỉnh/thành', 'Kênh MXH',
    'Người theo dõi', 'Đã xác minh', 'Ngày tạo hồ sơ',
    'Giá Ẩm thực', 'Giá Mỹ phẩm', 'Giá Thời trang',
    'Booking hoàn thành', 'Đánh giá', 'Lượt đánh giá', 'Email', 'Số điện thoại',
  ]);
  const row = sheet.getRow(2);
  assert.equal(row.getCell(col('Trạng thái')).value, 'Đang hoạt động');
  assert.equal(row.getCell(col('Kênh MXH')).value, 'TikTok: @gia.koc\nFacebook');
  assert.equal(row.getCell(col('Kênh MXH')).alignment?.wrapText, true);
  assert.equal(row.getCell(col('Người theo dõi')).value, 12000);
  assert.equal(row.getCell(col('Người theo dõi')).numFmt, '#,##0');
  assert.equal(row.getCell(col('Giá Thời trang')).value, 2000000);
  assert.equal(row.getCell(col('Giá Thời trang')).numFmt, '#,##0" ₫"');
  assert.equal(row.getCell(col('Giá Ẩm thực')).value, null);
  assert.equal(row.getCell(col('Đánh giá')).value, 4.7);
  const created = row.getCell(col('Ngày tạo hồ sơ'));
  assert.ok(created.value instanceof Date);
  assert.equal((created.value as Date).toISOString(), '2025-12-22T17:40:00.000Z');
  assert.equal(created.numFmt, 'dd/mm/yyyy hh:mm');
  const phone = row.getCell(col('Số điện thoại'));
  assert.equal(phone.type, ExcelJS.ValueType.String);
  assert.equal(phone.value, '0912 000 111', 'leading zero kept');

  const second = sheet.getRow(3);
  const name = second.getCell(col('Tên KOC'));
  assert.equal(name.type, ExcelJS.ValueType.String, 'formula-looking text stays plain text');
  assert.equal(name.value, '=HYPERLINK("http://evil.test")');
  assert.equal(second.getCell(col('Trạng thái')).value, 'Đã khóa');
  assert.equal(second.getCell(col('Giá Ẩm thực')).value, 900000);
  assert.equal((second.getCell(1).fill as any)?.fgColor?.argb, 'FFFDF4F1', 'zebra stripe');

  for (const forbidden of ['bank', 'ngân hàng', 'tài khoản', 'cccd', 'hợp đồng', 'contract']) {
    assert.equal(headers.some(h => h.toLowerCase().includes(forbidden)), false, forbidden);
  }
});

test('an empty result still produces a header-only workbook', async () => {
  const { sheet } = await readSheet(await buildKocWorkbook([], []));
  assert.equal(sheet.actualRowCount, 1);
});
