// Admin "Xuất Excel" for the KOC directory: downloads the .xlsx built by
// GET /api/admin/kocs/export with the filters currently shown in the table.

export function kocExportPath(filters = {}) {
  const qs = new URLSearchParams();
  const searchBy = ["email", "phone"].includes(filters.searchBy) ? filters.searchBy : "name";
  const search = String(filters.search || "").trim();
  if (search) {
    qs.set("searchBy", searchBy);
    qs.set("search", search);
  }
  if (filters.status) qs.set("status", String(filters.status));
  const query = qs.toString();
  return "/api/admin/kocs/export" + (query ? "?" + query : "");
}

export function filenameFromDisposition(header, fallback = "koc-viet-kocs.xlsx", ext = "xlsx") {
  const match = /filename="?([^";]+)"?/i.exec(String(header || ""));
  const name = match ? match[1].trim() : "";
  // Only keep a plain file name with the expected extension; never let a header choose a path.
  return /^[\w.-]+$/.test(name) && name.toLowerCase().endsWith("." + ext) ? name : fallback;
}

export function downloadKocExport(filters, options = {}) {
  return downloadApiFile(kocExportPath(filters), { ...options, fallback: "koc-viet-kocs.xlsx", ext: "xlsx" });
}

// Shared by the admin exports: fetch an attachment and save it under the server's file name.
export async function downloadApiFile(path, { fallback, ext, fetchImpl = fetch, doc = document } = {}) {
  const res = await fetchImpl(path, { credentials: "same-origin" });
  if (!res.ok) {
    let message = "Không xuất được file (" + res.status + ")";
    try { message = (await res.json()).error || message; } catch (_) {}
    throw new Error(message);
  }
  const blob = await res.blob();
  const href = URL.createObjectURL(blob);
  const link = doc.createElement("a");
  link.href = href;
  link.download = filenameFromDisposition(res.headers.get("content-disposition"), fallback, ext);
  doc.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(href), 0);
  return link.download;
}
