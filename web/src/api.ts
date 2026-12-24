export class ApiError extends Error {
  constructor(public status: number, message: string, public retryAfter?: number) { super(message); }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      credentials: "same-origin",
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "Cannot reach the server. Check your connection and try again.");
  }
  let data: any = null;
  try { data = await res.json(); } catch { /* non-JSON */ }
  if (!res.ok) throw new ApiError(res.status, data?.message || `Request failed (${res.status})`, Number(res.headers.get("retry-after")) || undefined);
  return data as T;
}
export const api = {
  get: <T,>(p: string) => request<T>("GET", p),
  post: <T,>(p: string, b?: unknown) => request<T>("POST", p, b ?? {}),
  put: <T,>(p: string, b: unknown) => request<T>("PUT", p, b),
  del: <T,>(p: string) => request<T>("DELETE", p),
};

export interface Account { phone: string; operator: string; label: string; isActive: boolean; lastUsedAt: string | null; createdAt: string }
export interface ImportResult { total: number; valid: number; created: number; updated: number; rejected: { row: number; phone_no: string; error: string }[] }
export interface LogEntry {
  id: string; received_at: string; path: string; outcome: string; http_status: number | null; error: string | null;
  parsed: { sender: string; recipient: string; matched: boolean; operator: string; has_otp: boolean; parser?: string } | null;
  body: string | null; ip: string;
}
