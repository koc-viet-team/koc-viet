import assert from "node:assert/strict";
import test from "node:test";
import { contractExportPath, contractExportRangeError, downloadContractExport } from "./contract-export.js";

test("export path carries only the chosen dates", () => {
  assert.equal(contractExportPath(), "/api/admin/contracts/export");
  assert.equal(contractExportPath({ from: "", to: "" }), "/api/admin/contracts/export");
  assert.equal(contractExportPath({ from: "2026-12-01", to: "2026-12-31" }), "/api/admin/contracts/export?from=2026-12-01&to=2026-12-31");
  assert.equal(contractExportPath({ to: "2026-01-31" }), "/api/admin/contracts/export?to=2026-01-31");
});

test("date range is checked before asking the server", () => {
  assert.equal(contractExportRangeError({}), "");
  assert.equal(contractExportRangeError({ from: "2026-12-01", to: "2026-12-01" }), "");
  assert.match(contractExportRangeError({ from: "2026-12-31", to: "2026-12-01" }), /trước hoặc bằng/);
  assert.match(contractExportRangeError({ from: "01/12/2026" }), /bắt đầu không hợp lệ/);
  assert.match(contractExportRangeError({ to: "x" }), /kết thúc không hợp lệ/);
});

function fakeDoc() {
  const clicked = [];
  return {
    clicked,
    body: { appendChild() {} },
    createElement() {
      return { href: "", download: "", click() { clicked.push(this.download); }, remove() {} };
    },
  };
}

test("download saves the zip under the server's name; unsafe names fall back", async () => {
  const doc = fakeDoc();
  const requested = [];
  const reply = (filename) => async (path, init) => {
    requested.push(path);
    assert.equal(init.credentials, "same-origin");
    return new Response("PK", { headers: { "content-type": "application/zip", "content-disposition": `attachment; filename="${filename}"` } });
  };
  const name = await downloadContractExport({ from: "2026-12-01", to: "2026-12-31" },
    { fetchImpl: reply("koc-viet-hop-dong_20261201-20261231_xuat-20261223.zip"), doc });
  assert.equal(name, "koc-viet-hop-dong_20261201-20261231_xuat-20261223.zip");
  assert.equal(requested[0], "/api/admin/contracts/export?from=2026-12-01&to=2026-12-31");
  assert.equal(await downloadContractExport({}, { fetchImpl: reply("../evil.zip"), doc }), "koc-viet-hop-dong.zip");
  assert.equal(await downloadContractExport({}, { fetchImpl: reply("hop-dong.exe"), doc }), "koc-viet-hop-dong.zip");
});

test("invalid range or server error: message shown, nothing downloaded", async () => {
  const doc = fakeDoc();
  let calls = 0;
  const never = async () => { calls++; return new Response("PK"); };
  await assert.rejects(downloadContractExport({ from: "2026-12-31", to: "2026-12-01" }, { fetchImpl: never, doc }), /trước hoặc bằng/);
  assert.equal(calls, 0);
  const audit = async () => Response.json({ error: "Không ghi được nhật ký xuất hợp đồng nên chưa thể tải file. Vui lòng thử lại." }, { status: 503 });
  await assert.rejects(downloadContractExport({}, { fetchImpl: audit, doc }), /Không ghi được nhật ký/);
  const forbidden = async () => Response.json({ error: "Chỉ admin mới xuất được hợp đồng KOC" }, { status: 403 });
  await assert.rejects(downloadContractExport({}, { fetchImpl: forbidden, doc }), /Chỉ admin/);
  assert.deepEqual(doc.clicked, []);
});
