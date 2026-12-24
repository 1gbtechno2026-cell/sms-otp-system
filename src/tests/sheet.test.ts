/** Frontend parsing logic (web/src/lib/sheet.ts) — pure functions, no browser needed. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import Papa from "papaparse";
import { normalizeHeader, normalizePhone, rowsFromMatrix, MAX_FILE_ROWS, TEMPLATE_CSV } from "../../web/src/lib/sheet.js";

const csv = (text: string) => Papa.parse<string[]>(text.replace(/^﻿/, ""), { skipEmptyLines: false }).data;

describe("headers", () => {
  it("normalizes case, spaces, hyphens, BOM and aliases", () => {
    assert.equal(normalizeHeader("﻿ Phone-No "), "phone_no");
    const r = rowsFromMatrix(csv("﻿Phone No, PASSWORD ,Operator\n9876543210,pw,jio\n"));
    assert.equal(r.error, null);
    assert.deepEqual([r.rows[0].phone_no, r.rows[0].password, r.rows[0].operator], ["9876543210", "pw", "jio"]);
    assert.equal(rowsFromMatrix(csv("mobile,pass\n9876543210,x")).error, null);
  });
  it("reports missing required columns with a helpful message", () => {
    assert.match(rowsFromMatrix(csv("phone_no,secret\n9876543210,x")).error!, /Missing required column: password/);
    assert.match(rowsFromMatrix(csv("a,b\n1,2")).error!, /phone_no, password/);
  });
  it("empty file / header-only file", () => {
    assert.match(rowsFromMatrix([]).error!, /empty/);
    assert.match(rowsFromMatrix(csv("phone_no,password\n")).error!, /no data rows/);
  });
});

describe("rows", () => {
  it("keeps passwords exactly (spaces, leading zeros, quotes, commas, unicode)", () => {
    const r = rowsFromMatrix(csv('phone_no,password\n9876543210,"  sp ace, ""q"" "\n9876543211,007\n9876543212,pässwörd✓'));
    assert.deepEqual(r.rows.map((x) => x.password), ['  sp ace, "q" ', "007", "pässwörd✓"]);
    assert.equal(r.issues.length, 0);
  });
  it("accepts Excel-style numeric cells and +91 / spaced phones", () => {
    const r = rowsFromMatrix([["phone_no", "password"], [9876543210, 123456], ["+91 98765-43211", "x"], ["09876543212", "y"]]);
    assert.deepEqual(r.rows.map((x) => [x.phone_no, x.password]), [["9876543210", "123456"], ["9876543211", "x"], ["9876543212", "y"]]);
  });
  it("skips fully blank rows but keeps original row numbers", () => {
    const r = rowsFromMatrix(csv("phone_no,password\n9876543210,a\n,\n\n9876543211,b"));
    assert.equal(r.blankRows, 2);
    assert.deepEqual(r.rows.map((x) => x.fileRow), [2, 5]);
  });
  it("flags bad phone, empty password, long values and duplicates with the file row", () => {
    const r = rowsFromMatrix(csv(`phone_no,password,operator\n123,a,\n9876543210,,\n9876543211,${"x".repeat(129)},\n9876543212,ok,${"y".repeat(33)}\n9876543213,ok,\n9876543213,dup,`));
    assert.deepEqual(r.rows.map((x) => x.fileRow), [6]);
    assert.deepEqual(r.issues.map((i) => i.row), [2, 3, 4, 5, 7]);
    assert.match(r.issues[0].message, /10-digit/);
    assert.match(r.issues[4].message, /duplicate of row 6/);
  });
  it("short rows (missing trailing cells) don't crash", () => {
    const r = rowsFromMatrix(csv("phone_no,password,operator,label\n9876543210,pw"));
    assert.deepEqual([r.rows[0].operator, r.rows[0].label], ["", ""]);
  });
  it("enforces the per-file row limit", () => {
    const m: unknown[][] = [["phone_no", "password"]];
    for (let i = 0; i <= MAX_FILE_ROWS; i++) m.push([String(9000000000 + i), "x"]);
    assert.match(rowsFromMatrix(m).error!, /Too many rows/);
  });
  it("the downloadable template is itself valid", () => {
    const r = rowsFromMatrix(csv(TEMPLATE_CSV));
    assert.equal(r.error, null);
    assert.equal(r.rows.length, 1);
    assert.equal(r.issues.length, 0);
  });
  it("normalizePhone matches the server", () => {
    assert.equal(normalizePhone("+91 87967-23446"), "8796723446");
    assert.equal(normalizePhone("08796723446"), "8796723446");
  });
});
