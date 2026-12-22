import assert from "node:assert/strict";
import test from "node:test";
import { downloadKocExport, filenameFromDisposition, kocExportPath } from "./koc-export.js";

test("export path mirrors the KOC directory filters, without paging", () => {
  assert.equal(kocExportPath({ page: 3, search: "", searchBy: "name", status: "" }), "/api/admin/kocs/export");
  assert.equal(kocExportPath({ search: "  trần thị ", searchBy: "name", status: "active" }),
    "/api/admin/kocs/export?searchBy=name&search=tr%E1%BA%A7n+th%E1%BB%8B&status=active");
  assert.equal(kocExportPath({ search: "0900", searchBy: "phone" }), "/api/admin/kocs/export?searchBy=phone&search=0900");
  assert.equal(kocExportPath({ search: "x", searchBy: "bank_account" }), "/api/admin/kocs/export?searchBy=name&search=x");
  assert.equal(kocExportPath({ status: "locked" }), "/api/admin/kocs/export?status=locked");
  assert.equal(kocExportPath(), "/api/admin/kocs/export");
});

test("file name comes from the server header and is never a path", () => {
  assert.equal(filenameFromDisposition('attachment; filename="koc-viet-kocs-20261222.xlsx"'), "koc-viet-kocs-20261222.xlsx");
  assert.equal(filenameFromDisposition("attachment; filename=koc.xlsx"), "koc.xlsx");
  assert.equal(filenameFromDisposition('attachment; filename="../../evil.xlsx"'), "koc-viet-kocs.xlsx");
  assert.equal(filenameFromDisposition('attachment; filename="run.exe"'), "koc-viet-kocs.xlsx");
  assert.equal(filenameFromDisposition(null), "koc-viet-kocs.xlsx");
  assert.equal(filenameFromDisposition('attachment; filename="old.csv"'), "koc-viet-kocs.xlsx");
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

test("download saves the workbook with the server's file name", async () => {
  const doc = fakeDoc();
  let requested = "";
  const fetchImpl = async (path, init) => {
    requested = path;
    assert.equal(init.credentials, "same-origin");
    return new Response("﻿Mã KOC\r\n", {
      headers: { "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "content-disposition": 'attachment; filename="koc-viet-kocs-20261222.xlsx"' },
    });
  };
  const name = await downloadKocExport({ status: "active" }, { fetchImpl, doc });
  assert.equal(requested, "/api/admin/kocs/export?status=active");
  assert.equal(name, "koc-viet-kocs-20261222.xlsx");
  assert.deepEqual(doc.clicked, ["koc-viet-kocs-20261222.xlsx"]);
});

test("server errors are shown to the admin and nothing is downloaded", async () => {
  const doc = fakeDoc();
  const forbidden = async () => Response.json({ error: "Chỉ admin mới xuất được dữ liệu KOC" }, { status: 403 });
  await assert.rejects(downloadKocExport({}, { fetchImpl: forbidden, doc }), /Chỉ admin mới xuất được dữ liệu KOC/);
  const broken = async () => new Response("<html>", { status: 502 });
  await assert.rejects(downloadKocExport({}, { fetchImpl: broken, doc }), /Không xuất được file \(502\)/);
  assert.deepEqual(doc.clicked, []);
});
