// Admin "Xuất hợp đồng (ZIP)": downloads every signed KOC contract in a date range
// from GET /api/admin/contracts/export. The server checks the admin role and logs each download.
import { downloadApiFile } from "./koc-export.js";

const DAY = /^\d{4}-\d{2}-\d{2}$/;

// from/to come from <input type="date"> (YYYY-MM-DD); both are optional and inclusive.
export function contractExportRangeError({ from = "", to = "" } = {}) {
  if (from && !DAY.test(from)) return "Ngày bắt đầu không hợp lệ";
  if (to && !DAY.test(to)) return "Ngày kết thúc không hợp lệ";
  if (from && to && from > to) return "Ngày bắt đầu phải trước hoặc bằng ngày kết thúc";
  return "";
}

export function contractExportPath({ from = "", to = "" } = {}) {
  const qs = new URLSearchParams();
  if (from) qs.set("from", from);
  if (to) qs.set("to", to);
  const query = qs.toString();
  return "/api/admin/contracts/export" + (query ? "?" + query : "");
}

export async function downloadContractExport(range, options = {}) {
  const error = contractExportRangeError(range);
  if (error) throw new Error(error);
  return downloadApiFile(contractExportPath(range), { ...options, fallback: "koc-viet-hop-dong.zip", ext: "zip" });
}
