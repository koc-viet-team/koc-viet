// Admin bulk export of signed KOC contracts as one ZIP:
//   hop-dong/<ten-koc>_<id>.html  — printable copy of the stored signed contract
//   danh-sach-hop-dong.xlsx       — index: version, signed time, SHA-256, missing copies
//   HUONG-DAN.txt                 — how to print to PDF
// The stored contract_html was submitted by the KOC at registration, so each copy is
// locked down: a CSP blocks scripts, forms and every non-data: resource, and <meta>/<base>
// tags are dropped (a meta refresh is not covered by CSP).
import { PassThrough } from 'node:stream';
import archiver from 'archiver';
import ExcelJS from 'exceljs';
import { STATUS_LABELS, vietnamWallClock } from './kocExport.js';

export type ContractRow = {
  id: string;
  name: string | null;
  tier: string | null;
  status: string | null;
  contract_hash: string | null;
  contract_version: string | null;
  contract_signed_at: number | string | null;
  contract_html: string | null;
  created_at: number | string | null;
};

export const ZIP_CONTENT_TYPE = 'application/zip';
export const MAX_EXPORT_CONTRACTS = 2000;
export const MAX_EXPORT_HTML_BYTES = 200 * 1024 * 1024;

const VN_OFFSET_SECONDS = 7 * 3600; // Vietnam has no daylight saving time.
const DAY_SECONDS = 24 * 3600;
const BRAND = 'FFEE4D2D';

export type DateRange = { from: number | null; to: number | null; label: string };

function parseDay(value: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const [year, month, day] = match.slice(1).map(Number);
  const ms = Date.UTC(year, month - 1, day);
  const back = new Date(ms);
  if (back.getUTCFullYear() !== year || back.getUTCMonth() !== month - 1 || back.getUTCDate() !== day) return null;
  return ms / 1000 - VN_OFFSET_SECONDS; // 00:00 Vietnam time, in UTC seconds
}

// from/to are inclusive calendar days (YYYY-MM-DD, Vietnam time); either may be omitted.
// Returns [from, to) in UTC seconds.
export function parseContractDateRange(fromRaw: unknown, toRaw: unknown): DateRange | { error: string } {
  const fromText = String(fromRaw ?? '').trim();
  const toText = String(toRaw ?? '').trim();
  const from = fromText ? parseDay(fromText) : null;
  const toStart = toText ? parseDay(toText) : null;
  if (fromText && from === null) return { error: 'Ngày bắt đầu không hợp lệ (định dạng YYYY-MM-DD)' };
  if (toText && toStart === null) return { error: 'Ngày kết thúc không hợp lệ (định dạng YYYY-MM-DD)' };
  if (from !== null && toStart !== null && from > toStart) return { error: 'Ngày bắt đầu phải trước hoặc bằng ngày kết thúc' };
  const compact = (text: string) => text.replaceAll('-', '');
  const label = fromText || toText ? `${fromText ? compact(fromText) : 'dau'}-${toText ? compact(toText) : 'nay'}` : 'tat-ca';
  return { from, to: toStart === null ? null : toStart + DAY_SECONDS, label };
}

export function contractsZipFilename(nowSeconds: number, range: DateRange): string {
  const d = vietnamWallClock(nowSeconds) ?? new Date(0);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `koc-viet-hop-dong_${range.label}_xuat-${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}.zip`;
}

function slug(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'koc';
}

export function contractFileName(row: Pick<ContractRow, 'id' | 'name'>): string {
  return `hop-dong/${slug(String(row.name || ''))}_${slug(String(row.id))}.html`;
}

function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function stripUnsafeTags(html: string): string {
  return html.replace(/<\s*(meta|base)\b[^>]*>/gi, '');
}

// Same print layout as buildContractPrintDocument in front-end/src/admin.js.
export function contractPrintDocument(row: ContractRow): string {
  const csp = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'";
  return `<!doctype html><html lang="vi"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Hợp đồng KOC - ${escapeHtml(row.name)}</title>
<style>
  @page{size:A4 portrait;margin:21mm 23mm}
  *{box-sizing:border-box}
  html,body{margin:0;color:#000;background:#e5e7eb}
  body{padding:18px;font-family:"Be Vietnam Pro",Arial,sans-serif;font-size:13pt;line-height:1.35}
  .export-meta{width:210mm;margin:0 auto 10px;font-size:9pt;color:#374151;word-break:break-all}
  .contract-box{width:210mm;min-height:297mm;margin:0 auto;background:#fff!important;border:0!important;border-radius:0!important;box-shadow:0 2px 16px rgba(0,0,0,.16);overflow:visible!important;padding:21mm 23mm}
  .contract-header{background:#fff!important;color:#000!important;padding:0!important;text-align:center}
  .contract-title{font-size:15pt!important;font-weight:700!important;text-transform:uppercase;margin:0 0 4pt!important;letter-spacing:0!important}
  .contract-subtitle,.contract-header .doc-no{color:#000!important;font-size:11pt!important;margin:0 0 4pt!important}
  .contract-header .doc-no{text-align:left;margin-top:10pt!important}
  .contract-scroll{max-height:none!important;overflow:visible!important;padding:0!important;background:#fff!important;color:#000!important;font-size:13pt!important;line-height:1.35!important}
  .contract-basis{margin:10pt 0!important;padding:0!important;background:#fff!important;border:0!important;border-radius:0!important;font-size:13pt!important}
  .contract-basis ul{margin:4pt 0 8pt 24pt!important;padding:0!important}
  .contract-basis li{margin:0 0 3pt!important}
  .contract-party{margin:8pt 0!important;padding:0!important;border:0!important;border-radius:0!important;font-size:13pt!important}
  .contract-party b{color:#000!important}
  .contract-party .party-label{display:block!important;background:none!important;color:#000!important;border-radius:0!important;padding:0!important;margin:8pt 0 3pt!important;font-size:13pt!important;font-weight:700!important}
  .contract-scroll p{margin:0 0 6pt!important;text-align:justify}
  .contract-article-title{font-size:13pt!important;font-weight:700!important;color:#000!important;margin:10pt 0 5pt!important;padding:0!important;border:0!important;page-break-after:avoid}
  .contract-scroll .term-def b{color:#000!important}
  .contract-table{width:100%!important;border-collapse:collapse!important;margin:8pt 0 10pt!important;font-size:11pt!important;page-break-inside:auto}
  .contract-table tr{page-break-inside:avoid}
  .contract-table th,.contract-table td{border:1px solid #000!important;background:#fff!important;color:#000!important;padding:4pt 5pt!important;vertical-align:middle!important;text-align:left!important}
  .contract-table th{font-weight:700!important;text-align:center!important}
  .contract-signblock{display:flex!important;gap:12mm!important;margin-top:14pt!important;padding-top:0!important;border:0!important;font-size:12pt!important;page-break-inside:avoid;text-align:center}
  .contract-signblock>div{flex:1!important}
  .contract-signblock .sign-label{font-weight:700!important;color:#000!important;margin-bottom:5pt!important}
  .contract-signblock img{margin:5pt auto!important}
  .contract-endnote{margin-top:14pt!important;font-size:10.5pt!important;font-style:italic!important;color:#000!important}
  @media print{
    html,body{background:#fff!important}
    body{padding:0!important}
    .export-meta{display:none}
    .contract-box{width:auto!important;min-height:0!important;margin:0!important;padding:0!important;box-shadow:none!important}
  }
</style>
</head><body>
<div class="export-meta">Mã KOC: ${escapeHtml(row.id)} · Phiên bản: ${escapeHtml(row.contract_version || 'KOC')} · SHA-256: ${escapeHtml(row.contract_hash)}</div>
${stripUnsafeTags(String(row.contract_html || ''))}
</body></html>`;
}

const GUIDE = `HƯỚNG DẪN SỬ DỤNG FILE XUẤT HỢP ĐỒNG KOC
==========================================

1. Thư mục "hop-dong" chứa bản hợp đồng điện tử đã ký của từng KOC (file .html).
2. Mở file bằng Chrome/Edge, bấm Ctrl+P, chọn "Lưu dưới dạng PDF".
   Nhớ tắt "Đầu trang và chân trang" để PDF không có đường dẫn file.
3. File "danh-sach-hop-dong.xlsx" liệt kê toàn bộ hợp đồng trong lần xuất này:
   phiên bản, thời điểm ký, mã SHA-256 dùng để đối chiếu với hệ thống,
   và những hồ sơ cũ chưa lưu bản hợp đồng đầy đủ (không có file .html).

LƯU Ý BẢO MẬT: file chứa CCCD, số điện thoại, tài khoản ngân hàng và chữ ký thật
của KOC. Chỉ lưu và chia sẻ qua kênh nội bộ được phép; xóa khi không còn cần.
`;

async function buildIndexWorkbook(rows: ContractRow[]): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'KOC Việt';
  const sheet = workbook.addWorksheet('Hợp đồng KOC', { views: [{ state: 'frozen', xSplit: 2, ySplit: 1 }] });
  sheet.columns = [
    { header: 'Mã KOC', key: 'id', width: 24 },
    { header: 'Tên KOC', key: 'name', width: 28 },
    { header: 'Hạng', key: 'tier', width: 10 },
    { header: 'Trạng thái', key: 'status', width: 20 },
    { header: 'Phiên bản', key: 'version', width: 14 },
    { header: 'Thời điểm ký', key: 'signed', width: 18, style: { numFmt: 'dd/mm/yyyy hh:mm' } },
    { header: 'SHA-256', key: 'hash', width: 70 },
    { header: 'File trong ZIP / Ghi chú', key: 'file', width: 50 },
  ];
  const header = sheet.getRow(1);
  header.height = 26;
  header.eachCell(cell => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND } };
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
  });
  for (const row of rows) {
    // String cells only: names come from user input and must never become formulas.
    sheet.addRow({
      id: String(row.id),
      name: String(row.name || ''),
      tier: String(row.tier || ''),
      status: STATUS_LABELS[String(row.status)] || String(row.status || ''),
      version: String(row.contract_version || ''),
      signed: vietnamWallClock(row.contract_signed_at),
      hash: String(row.contract_hash || ''),
      file: row.contract_html ? contractFileName(row) : 'Hồ sơ cũ chưa lưu bản hợp đồng và chữ ký đầy đủ',
    });
  }
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: 8 } };
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

export async function buildContractsZip(rows: ContractRow[]): Promise<Buffer> {
  const archive = archiver('zip', { zlib: { level: 6 } });
  const sink = new PassThrough();
  const chunks: Buffer[] = [];
  sink.on('data', chunk => chunks.push(chunk as Buffer));
  const done = new Promise<void>((resolve, reject) => {
    sink.on('end', resolve);
    sink.on('error', reject);
    archive.on('error', reject);
  });
  archive.pipe(sink);
  archive.append(GUIDE, { name: 'HUONG-DAN.txt' });
  archive.append(await buildIndexWorkbook(rows), { name: 'danh-sach-hop-dong.xlsx' });
  for (const row of rows) {
    if (row.contract_html) archive.append(contractPrintDocument(row), { name: contractFileName(row) });
  }
  await archive.finalize();
  await done;
  return Buffer.concat(chunks);
}
