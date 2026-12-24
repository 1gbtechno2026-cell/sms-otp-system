/**
 * Turns a spreadsheet (as a matrix of cells) into account rows. Pure functions: no DOM, no network,
 * so they run under node for tests.
 */
export interface SheetRow {
  /** 1-based row number in the original file (header = row 1). */
  fileRow: number;
  phone_no: string;
  password: string;
  operator: string;
  label: string;
}
export interface SheetIssue { row: number; message: string }
export interface SheetResult {
  rows: SheetRow[];
  issues: SheetIssue[];
  /** Fatal problem (e.g. required header missing). When set, rows is empty. */
  error: string | null;
  blankRows: number;
}

const ALIASES: Record<string, string> = {
  phone_no: "phone_no", phone: "phone_no", phone_number: "phone_no", phoneno: "phone_no", mobile: "phone_no", mobile_no: "phone_no",
  password: "password", pass: "password", pwd: "password",
  operator: "operator", label: "label",
};

export const normalizeHeader = (h: unknown) =>
  String(h ?? "").replace(/^﻿/, "").trim().toLowerCase().replace(/[\s\-.]+/g, "_");

const cell = (v: unknown) => (v === null || v === undefined ? "" : v instanceof Date ? v.toISOString() : String(v));

export const MAX_FILE_ROWS = 5000;

/** Validate one phone cell the way the server does, so the preview agrees with the import. */
export function normalizePhone(raw: string): string {
  let d = raw.replace(/\D/g, "");
  if (d.length === 12 && d.startsWith("91")) d = d.slice(2);
  if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
  return d;
}

export function rowsFromMatrix(matrix: unknown[][]): SheetResult {
  const empty = (error: string): SheetResult => ({ rows: [], issues: [], error, blankRows: 0 });
  if (!matrix.length) return empty("The file is empty.");

  const cols: Record<string, number> = {};
  matrix[0].forEach((h, i) => {
    const key = ALIASES[normalizeHeader(h)];
    if (key && !(key in cols)) cols[key] = i;
  });
  const missing = ["phone_no", "password"].filter((k) => !(k in cols));
  if (missing.length) {
    return empty(`Missing required column${missing.length > 1 ? "s" : ""}: ${missing.join(", ")}. The first row must contain the headers phone_no and password.`);
  }
  if (matrix.length - 1 > MAX_FILE_ROWS) return empty(`Too many rows (${matrix.length - 1}). The limit is ${MAX_FILE_ROWS} per file.`);

  const rows: SheetRow[] = [];
  const issues: SheetIssue[] = [];
  const seen = new Map<string, number>();
  let blankRows = 0;

  for (let i = 1; i < matrix.length; i++) {
    const fileRow = i + 1;
    const r = matrix[i] ?? [];
    const phoneRaw = cell(r[cols.phone_no]);
    const password = cell(r[cols.password]); // never trimmed
    const operator = "operator" in cols ? cell(r[cols.operator]).trim() : "";
    const label = "label" in cols ? cell(r[cols.label]).trim() : "";
    if (!phoneRaw.trim() && !password && !operator && !label) { blankRows++; continue; }

    const phone = normalizePhone(phoneRaw);
    if (!/^\d{10}$/.test(phone)) { issues.push({ row: fileRow, message: `phone_no "${phoneRaw}" is not a 10-digit number` }); continue; }
    if (!password) { issues.push({ row: fileRow, message: "password is empty" }); continue; }
    if (password.length > 128) { issues.push({ row: fileRow, message: "password is longer than 128 characters" }); continue; }
    if (operator.length > 32) { issues.push({ row: fileRow, message: "operator is longer than 32 characters" }); continue; }
    if (seen.has(phone)) { issues.push({ row: fileRow, message: `duplicate of row ${seen.get(phone)} (${phone})` }); continue; }
    seen.set(phone, fileRow);
    rows.push({ fileRow, phone_no: phone, password, operator, label });
  }
  if (!rows.length && !issues.length) return { rows, issues, error: "The file has headers but no data rows.", blankRows };
  return { rows, issues, error: null, blankRows };
}

export const TEMPLATE_CSV = "phone_no,password,operator,label\n9876543210,example-password,JIO,Card phone 1\n";
