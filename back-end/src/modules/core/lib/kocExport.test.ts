import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildKocCsv,
  csvCell,
  formatVietnamDateTime,
  kocExportFilename,
  phoneCell,
  type ExportKoc,
} from './kocExport.js';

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

function rows(csv: string) {
  assert.ok(csv.startsWith('﻿'), 'UTF-8 BOM for Excel');
  assert.ok(csv.endsWith('\r\n'));
  return csv.slice(1).trimEnd().split('\r\n');
}

test('cells are quoted when needed and formulas are neutralized', () => {
  assert.equal(csvCell('Bình thường'), 'Bình thường');
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell('nói "xin chào"'), '"nói ""xin chào"""');
  assert.equal(csvCell('dòng 1\ndòng 2'), '"dòng 1\ndòng 2"');
  assert.equal(csvCell(null), '');
  assert.equal(csvCell(undefined), '');
  assert.equal(csvCell(1500000), '1500000');
  assert.equal(csvCell(Number.NaN), '');
  for (const attack of ['=HYPERLINK("http://evil.test")', '+1+1', '-2+3', '@SUM(A1)', '\tx', '\rx']) {
    const cell = csvCell(attack);
    assert.ok(cell.replace(/^"/, '').startsWith("'"), `neutralized: ${JSON.stringify(attack)} -> ${cell}`);
  }
});

test('phone numbers keep their leading zero and cannot carry a formula', () => {
  assert.equal(csvCell(phoneCell('0912 000 111')), '"=""0912 000 111"""');
  assert.equal(csvCell(phoneCell('+84912000111')), '"=""+84912000111"""');
  assert.equal(csvCell(phoneCell('0912"&HYPERLINK("x")&"')), '"=""0912"""');
  assert.equal(phoneCell(''), null);
  assert.equal(phoneCell(null), null);
});

test('dates are shown in Vietnam time and the file is named by day', () => {
  assert.equal(formatVietnamDateTime(1_766_400_000), '22/12/2025 17:40');
  assert.equal(formatVietnamDateTime(0), '');
  assert.equal(formatVietnamDateTime('abc'), '');
  // 23:30 UTC is already the next day in Vietnam.
  assert.equal(kocExportFilename(Date.UTC(2026, 11, 21, 23, 30) / 1000), 'koc-viet-kocs-20261222.csv');
});

test('the CSV has one price column per category and no sensitive columns', () => {
  const csv = buildKocCsv(
    [koc(), koc({ id: 'koc-2', name: 'KOC Giả 2', status: 'locked', categories: [], socials: '[]', phone: null, email: null, followers_verified: false, rating: null })],
    [
      { koc_id: 'koc-1', category: 'Thời trang', price: '2000000' },
      { koc_id: 'koc-1', category: 'Mỹ phẩm', price: 1500000 },
      { koc_id: 'koc-2', category: 'Ẩm thực', price: 900000 },
    ],
  );
  const [header, first, second, ...rest] = rows(csv);
  assert.equal(rest.length, 0);
  assert.equal(header, [
    'Mã KOC', 'Tên KOC', 'Trạng thái', 'Hạng', 'Ngành hàng', 'Tỉnh/thành', 'Kênh MXH',
    'Số người theo dõi', 'Đã xác minh người theo dõi', 'Ngày tạo hồ sơ',
    'Giá Ẩm thực (VNĐ)', 'Giá Mỹ phẩm (VNĐ)', 'Giá Thời trang (VNĐ)',
    'Booking hoàn thành', 'Đánh giá', 'Số lượt đánh giá', 'Email', 'Số điện thoại',
  ].join(','));
  assert.equal(first, [
    'koc-1', 'Nguyễn Văn Giả', 'Đang hoạt động', 'Micro', '"Thời trang, Mỹ phẩm"', 'Hà Nội',
    'TikTok: @gia.koc | Facebook', '12000', 'Có', '22/12/2025 17:40',
    '', '1500000', '2000000', '3', '4.7', '2', 'gia@example.test', '"=""0912 000 111"""',
  ].join(','));
  assert.equal(second, [
    'koc-2', 'KOC Giả 2', 'Đã khóa', 'Micro', '', 'Hà Nội', '', '12000', 'Chưa', '22/12/2025 17:40',
    '900000', '', '', '3', '0', '2', '', '',
  ].join(','));
  for (const forbidden of ['bank', 'Ngân hàng', 'tài khoản', 'CCCD', 'contract', 'Hợp đồng']) {
    assert.equal(header.toLowerCase().includes(forbidden.toLowerCase()), false, forbidden);
  }
});

test('an empty result still produces a header-only file', () => {
  const lines = rows(buildKocCsv([], []));
  assert.equal(lines.length, 1);
  assert.ok(lines[0].startsWith('Mã KOC,Tên KOC'));
});
