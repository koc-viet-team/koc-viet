// Admin export of KOC profiles as a formatted Excel workbook (.xlsx).
// Deliberately excludes bank details, identity documents and contracts.
// The workbook is only ever written here, never read from user input.
import ExcelJS from 'exceljs';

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

export const XLSX_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export const STATUS_LABELS: Record<string, string> = {
  pending: 'Chờ duyệt',
  leader_ok: 'Trưởng nhóm đã duyệt',
  active: 'Đang hoạt động',
  locked: 'Đã khóa',
  rejected: 'Đã từ chối',
};

const BRAND = 'FFEE4D2D'; // --primary in front-end/public/styles/main.css
const STRIPE = 'FFFDF4F1';
const GRID = 'FFE5E7EB';
const VN_OFFSET_SECONDS = 7 * 3600; // Vietnam has no daylight saving time.

const FORMATS = {
  integer: '#,##0',
  money: '#,##0" ₫"',
  rating: '0.0',
  datetime: 'dd/mm/yyyy hh:mm',
} as const;

type Column = {
  header: string;
  kind: 'text' | 'wrap' | keyof typeof FORMATS;
  width?: number;
  value: (koc: ExportKoc, prices: Map<string, number> | undefined) => unknown;
};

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
    .join('\n');
}

// Excel stores wall-clock time without a zone, so shift to Vietnam time.
export function vietnamWallClock(seconds: unknown): Date | null {
  const value = Number(seconds);
  if (!Number.isFinite(value) || value <= 0) return null;
  return new Date((value + VN_OFFSET_SECONDS) * 1000);
}

export function kocExportFilename(nowSeconds: number): string {
  const d = vietnamWallClock(nowSeconds) ?? new Date(0);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `koc-viet-kocs-${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}.xlsx`;
}

function columnsFor(priceCategories: string[]): Column[] {
  return [
    { header: 'Mã KOC', kind: 'text', value: k => k.id },
    { header: 'Tên KOC', kind: 'text', value: k => k.name || '' },
    { header: 'Trạng thái', kind: 'text', value: k => STATUS_LABELS[String(k.status)] || k.status || '' },
    { header: 'Hạng', kind: 'text', value: k => k.tier || '' },
    { header: 'Ngành hàng', kind: 'wrap', width: 28, value: k => textList(k.categories).join(', ') },
    { header: 'Tỉnh/thành', kind: 'text', value: k => k.province || '' },
    { header: 'Kênh MXH', kind: 'wrap', width: 34, value: k => socialsText(k.socials) },
    { header: 'Người theo dõi', kind: 'integer', value: k => toNumber(k.followers) },
    { header: 'Đã xác minh', kind: 'text', value: k => (k.followers_verified ? 'Có' : 'Chưa') },
    { header: 'Ngày tạo hồ sơ', kind: 'datetime', width: 18, value: k => vietnamWallClock(k.created_at) },
    ...priceCategories.map((category): Column => ({
      header: `Giá ${category}`, kind: 'money', value: (_k, prices) => prices?.get(category) ?? null,
    })),
    { header: 'Booking hoàn thành', kind: 'integer', value: k => toNumber(k.completed_bookings) },
    { header: 'Đánh giá', kind: 'rating', value: k => Math.round(toNumber(k.rating) * 10) / 10 },
    { header: 'Lượt đánh giá', kind: 'integer', value: k => toNumber(k.reviews_count) },
    { header: 'Email', kind: 'text', value: k => k.email || '' },
    // A string cell keeps the leading zero; Excel never evaluates it as a formula.
    { header: 'Số điện thoại', kind: 'text', value: k => String(k.phone || '').trim() },
  ];
}

function displayLength(value: unknown, kind: Column['kind']): number {
  if (value === null || value === undefined || value === '') return 0;
  if (kind === 'datetime') return 16;
  if (typeof value === 'number') return value.toLocaleString('vi-VN').length + (kind === 'money' ? 2 : 0);
  return Math.max(...String(value).split('\n').map(line => line.length));
}

export async function buildKocWorkbook(kocs: ExportKoc[], prices: ExportPrice[]): Promise<Buffer> {
  const priceByKoc = new Map<string, Map<string, number>>();
  const categorySet = new Set<string>();
  for (const row of prices) {
    const category = String(row.category || '').trim();
    if (!category) continue;
    categorySet.add(category);
    if (!priceByKoc.has(row.koc_id)) priceByKoc.set(row.koc_id, new Map());
    priceByKoc.get(row.koc_id)!.set(category, Math.round(toNumber(row.price)));
  }
  const columns = columnsFor([...categorySet].sort((a, b) => a.localeCompare(b, 'vi')));

  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'KOC Việt';
  const sheet = workbook.addWorksheet('Danh sách KOC', {
    views: [{ state: 'frozen', xSplit: 2, ySplit: 1 }], // keep header + KOC name visible
    properties: { defaultRowHeight: 20 },
  });

  const header = sheet.addRow(columns.map(column => column.header));
  header.height = 30;
  header.eachCell(cell => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND } };
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
  });

  const widths = columns.map(column => Math.max(column.header.length, 8));
  kocs.forEach((koc, index) => {
    const values = columns.map(column => column.value(koc, priceByKoc.get(koc.id)));
    const row = sheet.addRow(values);
    values.forEach((value, i) => { widths[i] = Math.max(widths[i], displayLength(value, columns[i].kind)); });
    row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
      const column = columns[colNumber - 1];
      if (column.kind in FORMATS) cell.numFmt = FORMATS[column.kind as keyof typeof FORMATS];
      cell.alignment = {
        vertical: 'top',
        wrapText: column.kind === 'wrap',
        horizontal: column.kind === 'text' || column.kind === 'wrap' ? 'left' : 'right',
      };
      cell.border = { bottom: { style: 'thin', color: { argb: GRID } } };
      if (index % 2 === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STRIPE } };
    });
  });

  columns.forEach((column, i) => {
    sheet.getColumn(i + 1).width = column.width ?? Math.min(Math.max(widths[i] + 2, 10), 45);
  });
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };

  return Buffer.from(await workbook.xlsx.writeBuffer());
}
