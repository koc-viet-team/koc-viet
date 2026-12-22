// Admin export of KOC profiles as a CSV file that opens directly in Excel.
// Deliberately excludes bank details, identity documents and contracts.

export type ExportKoc = {
  id: string;
  name: string | null;
  status: string | null;
  tier: string | null;
  categories: unknown;
  province: string | null;
  socials: unknown;
  followers: number | string | null;
  followers_verified: boolean;
  created_at: number | string | null;
  completed_bookings: number | string | null;
  rating: number | string | null;
  reviews_count: number | string | null;
  email: string | null;
  phone: string | null;
};

export type ExportPrice = { koc_id: string; category: string; price: number | string };

const STATUS_LABELS: Record<string, string> = {
  pending: 'Chờ duyệt',
  leader_ok: 'Trưởng nhóm đã duyệt',
  active: 'Đang hoạt động',
  locked: 'Đã khóa',
  rejected: 'Đã từ chối',
};

// Excel/LibreOffice evaluate cells starting with these characters as formulas.
// Names, bios and links are user-supplied, so text cells are neutralized.
const FORMULA_PREFIX = /^[=+\-@\t\r]/;

// Text Excel must keep verbatim (leading zeros of phone numbers). Only digits,
// "+" and spaces survive, so the generated ="..." cannot carry a formula.
export class ExcelText {
  readonly value: string;
  constructor(value: string) { this.value = value; }
}

export function phoneCell(value: unknown): ExcelText | null {
  const phone = String(value ?? '').replace(/[^0-9+ ]/g, '').trim();
  return phone ? new ExcelText(phone) : null;
}

export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (value instanceof ExcelText) return `"=""${value.value}"""`;
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  let text = String(value);
  if (FORMULA_PREFIX.test(text)) text = `'${text}`;
  return /[",\r\n;]/.test(text) || text !== text.trim() ? `"${text.replaceAll('"', '""')}"` : text;
}

// Vietnam has no daylight saving time, so UTC+7 is exact.
export function formatVietnamDateTime(seconds: unknown): string {
  const value = Number(seconds);
  if (!Number.isFinite(value) || value <= 0) return '';
  const d = new Date((value + 7 * 3600) * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)}/${d.getUTCFullYear()} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

function toNumber(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function textList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string').map(item => item.trim()).filter(Boolean)
    : [];
}

function socialsText(value: unknown): string {
  if (!Array.isArray(value)) return '';
  return value
    .filter(item => item && typeof item === 'object' && (item as any).platform)
    .map(item => {
      const { platform, handle } = item as { platform: string; handle?: string };
      return handle ? `${platform}: ${String(handle).trim()}` : platform;
    })
    .join(' | ');
}

export function kocExportFilename(nowSeconds: number): string {
  const day = formatVietnamDateTime(nowSeconds).slice(0, 10).split('/').reverse().join('');
  return `koc-viet-kocs-${day}.csv`;
}

export function buildKocCsv(kocs: ExportKoc[], prices: ExportPrice[]): string {
  const priceByKoc = new Map<string, Map<string, number>>();
  const priceCategories = new Set<string>();
  for (const row of prices) {
    const category = String(row.category || '').trim();
    if (!category) continue;
    priceCategories.add(category);
    if (!priceByKoc.has(row.koc_id)) priceByKoc.set(row.koc_id, new Map());
    priceByKoc.get(row.koc_id)!.set(category, Math.round(toNumber(row.price)));
  }
  const categories = [...priceCategories].sort((a, b) => a.localeCompare(b, 'vi'));

  const header = [
    'Mã KOC', 'Tên KOC', 'Trạng thái', 'Hạng', 'Ngành hàng', 'Tỉnh/thành', 'Kênh MXH',
    'Số người theo dõi', 'Đã xác minh người theo dõi', 'Ngày tạo hồ sơ',
    ...categories.map(category => `Giá ${category} (VNĐ)`),
    'Booking hoàn thành', 'Đánh giá', 'Số lượt đánh giá', 'Email', 'Số điện thoại',
  ];
  const lines = [header.map(csvCell).join(',')];
  for (const koc of kocs) {
    const kocPrices = priceByKoc.get(koc.id);
    const cells: unknown[] = [
      koc.id,
      koc.name,
      STATUS_LABELS[String(koc.status)] || koc.status,
      koc.tier,
      textList(koc.categories).join(', '),
      koc.province,
      socialsText(koc.socials),
      toNumber(koc.followers),
      koc.followers_verified ? 'Có' : 'Chưa',
      formatVietnamDateTime(koc.created_at),
      ...categories.map(category => kocPrices?.get(category) ?? null),
      toNumber(koc.completed_bookings),
      Math.round(toNumber(koc.rating) * 10) / 10,
      toNumber(koc.reviews_count),
      koc.email,
      phoneCell(koc.phone),
    ];
    lines.push(cells.map(csvCell).join(','));
  }
  // BOM so Excel detects UTF-8 (Vietnamese diacritics); CRLF per RFC 4180.
  return `﻿${lines.join('\r\n')}\r\n`;
}
