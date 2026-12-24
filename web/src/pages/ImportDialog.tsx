import { useRef, useState } from "react";
import { api, ApiError, type ImportResult } from "../api";
import { parseUpload } from "../lib/parseFile";
import { TEMPLATE_CSV, type SheetResult, type SheetRow } from "../lib/sheet";

const BATCH = 100;
type Problem = { row: number; message: string };
interface Totals { created: number; updated: number; problems: Problem[] }

/** Send rows in batches. Server rejections are mapped back to the row numbers of the ORIGINAL file. */
async function sendBatches(rows: SheetRow[], dryRun: boolean, onProgress: (done: number) => void): Promise<Totals> {
  const t: Totals = { created: 0, updated: 0, problems: [] };
  for (let i = 0; i < rows.length; i += BATCH) {
    const chunk = rows.slice(i, i + BATCH);
    const r = await api.post<ImportResult>("/api/accounts/import", {
      dry_run: dryRun,
      row_offset: i,
      rows: chunk.map(({ phone_no, password, operator, label }) => ({ phone_no, password, operator, label })),
    });
    t.created += r.created; t.updated += r.updated;
    for (const rej of r.rejected) t.problems.push({ row: chunk[rej.row - i - 2]?.fileRow ?? rej.row, message: rej.error });
    onProgress(Math.min(rows.length, i + BATCH));
  }
  return t;
}

export function ImportDialog({ onClose, onImported, onUnauthorized }: { onClose: () => void; onImported: () => void; onUnauthorized: () => void }) {
  const [sheet, setSheet] = useState<SheetResult | null>(null);
  const [fileName, setFileName] = useState("");
  const [check, setCheck] = useState<Totals | null>(null);
  const [result, setResult] = useState<Totals | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);

  const fail = (e: unknown) => {
    if (e instanceof ApiError && e.status === 401) return onUnauthorized();
    setError(e instanceof ApiError ? e.message : "Something went wrong");
  };

  const pick = async (file: File | undefined) => {
    if (!file) return;
    setSheet(null); setCheck(null); setResult(null); setError(""); setFileName(file.name);
    const parsed = await parseUpload(file);
    setSheet(parsed);
    if (parsed.rows.length) {
      try { setProgress(0); setCheck(await sendBatches(parsed.rows, true, setProgress)); } catch (e) { fail(e); } finally { setProgress(null); }
    }
  };

  const run = async () => {
    if (!sheet) return;
    setError("");
    try {
      setProgress(0);
      setResult(await sendBatches(sheet.rows, false, setProgress));
      onImported();
    } catch (e) { fail(e); } finally { setProgress(null); }
  };

  const download = () => {
    const url = URL.createObjectURL(new Blob([TEMPLATE_CSV], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url; a.download = "accounts-template.csv"; a.style.display = "none";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000); // revoking right away can cancel the download
  };

  const allProblems = [...(sheet?.issues ?? []).map((i) => ({ row: i.row, message: i.message })), ...(check?.problems ?? [])].sort((a, b) => a.row - b.row);
  const importable = sheet ? sheet.rows.length - (check?.problems.length ?? 0) : 0;
  const busy = progress !== null;

  return (
    <div className="overlay" role="presentation">
      <div className="dialog wide" role="dialog" aria-modal="true" aria-labelledby="imp-title">
        <h2 id="imp-title">Import accounts</h2>
        {!result && (
          <>
            <p className="muted">Upload a <strong>.csv</strong> or <strong>.xlsx</strong> file. The first row must have the headers <code>phone_no</code> and <code>password</code>; <code>operator</code> and <code>label</code> are optional. Existing phones are updated.</p>
            <div className="row">
              <label className="filebtn">Choose file
                <input ref={input} type="file" accept=".csv,.xlsx,text/csv" onChange={(e) => pick(e.target.files?.[0])} aria-label="File" />
              </label>
              <button className="link" onClick={download}>Download template</button>
              {fileName && <span className="muted">{fileName}</span>}
            </div>
            <p className="muted small">In Excel, format the password column as <em>Text</em> so passwords such as <code>007</code> keep their leading zeros.</p>
          </>
        )}

        {sheet?.error && <p className="error" role="alert">{sheet.error}</p>}
        {busy && <p role="status">Working… {progress}/{sheet?.rows.length}</p>}
        {error && <p className="error" role="alert">{error}</p>}

        {sheet && !sheet.error && !result && !busy && (
          <>
            <p role="status" data-testid="summary">
              <strong>{importable}</strong> account{importable === 1 ? "" : "s"} ready to import
              {check && <> ({check.created} new, {check.updated} existing)</>}
              {allProblems.length > 0 && <>, <strong className="bad">{allProblems.length}</strong> row{allProblems.length === 1 ? "" : "s"} skipped</>}
              {sheet.blankRows > 0 && <>, {sheet.blankRows} blank row{sheet.blankRows === 1 ? "" : "s"} ignored</>}.
            </p>
            {sheet.rows.length > 0 && (
              <div className="tablewrap short">
                <table>
                  <thead><tr><th>Row</th><th>Phone</th><th>Password</th><th>Operator</th><th>Label</th></tr></thead>
                  <tbody>
                    {sheet.rows.slice(0, 50).map((r) => (
                      <tr key={r.fileRow}><td>{r.fileRow}</td><td>{r.phone_no}</td><td>{"•".repeat(Math.min(8, r.password.length))}</td><td>{r.operator || "—"}</td><td>{r.label || "—"}</td></tr>
                    ))}
                  </tbody>
                </table>
                {sheet.rows.length > 50 && <p className="muted small">Showing the first 50 of {sheet.rows.length} rows.</p>}
              </div>
            )}
            {allProblems.length > 0 && (
              <details open>
                <summary>Skipped rows ({allProblems.length})</summary>
                <ul className="problems">{allProblems.slice(0, 200).map((p, i) => <li key={i}>Row {p.row}: {p.message}</li>)}</ul>
              </details>
            )}
          </>
        )}

        {result && (
          <div role="status" data-testid="result">
            <p><strong>Import complete.</strong> {result.created} created, {result.updated} updated{result.problems.length > 0 && <>, {result.problems.length} skipped</>}.</p>
            {result.problems.length > 0 && <ul className="problems">{result.problems.map((p, i) => <li key={i}>Row {p.row}: {p.message}</li>)}</ul>}
          </div>
        )}

        <div className="actions">
          <button onClick={onClose}>{result ? "Close" : "Cancel"}</button>
          {!result && <button className="primary" onClick={run} disabled={busy || importable === 0 || !!sheet?.error}>Import {importable > 0 ? importable : ""} account{importable === 1 ? "" : "s"}</button>}
        </div>
      </div>
    </div>
  );
}
