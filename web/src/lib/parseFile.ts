import Papa from "papaparse";
import readXlsx from "read-excel-file/browser";
import { rowsFromMatrix, type SheetResult } from "./sheet";

/** CSV text -> matrix. Everything stays a string, so "007" and leading-zero passwords survive. */
export function csvToMatrix(text: string): unknown[][] {
  const out = Papa.parse<string[]>(text.replace(/^﻿/, ""), { skipEmptyLines: false, header: false });
  return out.data;
}

/** Reads the first sheet. `trim:false`: the library trims cell text by default, which would alter passwords. */
export async function xlsxToMatrix(file: File): Promise<unknown[][]> {
  const sheets = await readXlsx(file, { trim: false } as never);
  const first = (sheets as unknown as Array<{ data: unknown[][] }>)[0];
  return first?.data ?? [];
}

export async function parseUpload(file: File): Promise<SheetResult> {
  const name = file.name.toLowerCase();
  try {
    if (name.endsWith(".csv") || name.endsWith(".txt") || file.type === "text/csv") return rowsFromMatrix(csvToMatrix(await file.text()));
    if (name.endsWith(".xlsx")) return rowsFromMatrix(await xlsxToMatrix(file));
  } catch (e) {
    return { rows: [], issues: [], blankRows: 0, error: `Could not read the file: ${e instanceof Error ? e.message : "unknown error"}` };
  }
  return { rows: [], issues: [], blankRows: 0, error: "Unsupported file type. Upload a .csv or .xlsx file (older .xls files must be saved as .xlsx or .csv)." };
}
