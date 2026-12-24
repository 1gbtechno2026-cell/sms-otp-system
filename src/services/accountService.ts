import { z } from "zod";
import { normalizePhone } from "../lib/phone.js";
import { hashPassword } from "../lib/password.js";
import { Account } from "../models/Account.js";
import { Phone } from "../models/Phone.js";

export const MAX_IMPORT_ROWS = 500;

const text = z.union([z.string(), z.number()]).transform((v) => String(v));

/** One upload row. The password is deliberately NOT trimmed or altered. */
export const rowSchema = z.object({
  phone_no: text.transform(normalizePhone).refine((p) => /^\d{10}$/.test(p), "phone_no must be 10 digits"),
  password: text.refine((p) => p.length >= 1 && p.length <= 128, "password must be 1-128 characters"),
  operator: z
    .union([z.string(), z.null(), z.undefined()])
    .transform((v) => (v ?? "").trim().toUpperCase())
    .refine((v) => v.length <= 32, "operator must be at most 32 characters")
    .optional(),
  label: z
    .union([z.string(), z.null(), z.undefined()])
    .transform((v) => (v ?? "").trim())
    .refine((v) => v.length <= 100, "label must be at most 100 characters")
    .optional(),
});
export type AccountRow = z.infer<typeof rowSchema>;

export interface RowError { row: number; phone_no: string; error: string }

/** Validate rows individually. `offset` shifts row numbers so batches report positions in the original file. */
export function validateRows(rows: unknown[], offset = 0) {
  const valid: AccountRow[] = [];
  const rejected: RowError[] = [];
  const seen = new Set<string>();
  rows.forEach((raw, i) => {
    const row = offset + i + 2; // row 1 is the header
    const parsed = rowSchema.safeParse(raw);
    const given = String((raw as { phone_no?: unknown })?.phone_no ?? "");
    if (!parsed.success) {
      rejected.push({ row, phone_no: given, error: parsed.error.issues.map((x) => x.message).join("; ") });
    } else if (seen.has(parsed.data.phone_no)) {
      rejected.push({ row, phone_no: parsed.data.phone_no, error: "duplicate phone_no in this file" });
    } else {
      seen.add(parsed.data.phone_no);
      valid.push(parsed.data);
    }
  });
  return { valid, rejected };
}

/** Create or update the account AND the matching phones row (so SMS matching keeps working). */
export async function upsertAccount(row: AccountRow): Promise<"created" | "updated"> {
  const passwordHash = await hashPassword(row.password);
  const set: Record<string, unknown> = { isActive: true };
  if (row.operator) set.operator = row.operator;
  if (row.label) set.label = row.label;
  await Phone.updateOne(
    { phone: row.phone_no },
    { $set: set, $setOnInsert: { phone: row.phone_no, ...(row.operator ? {} : { operator: "UNKNOWN" }) } },
    { upsert: true }
  );
  const r = await Account.updateOne(
    { phone: row.phone_no },
    { $set: { passwordHash, isActive: true }, $setOnInsert: { phone: row.phone_no } },
    { upsert: true }
  );
  return r.upsertedCount ? "created" : "updated";
}

export async function importRows(rows: unknown[], opts: { offset?: number; dryRun?: boolean }) {
  const { valid, rejected } = validateRows(rows, opts.offset ?? 0);
  let created = 0, updated = 0;
  if (opts.dryRun) {
    const existing = new Set((await Account.find({ phone: { $in: valid.map((v) => v.phone_no) } }, { phone: 1 }).lean()).map((a) => a.phone));
    for (const v of valid) existing.has(v.phone_no) ? updated++ : created++;
  } else {
    // 4 at a time: scrypt runs on libuv's thread pool.
    for (let i = 0; i < valid.length; i += 4) {
      const res = await Promise.all(valid.slice(i, i + 4).map(upsertAccount));
      for (const r of res) r === "created" ? created++ : updated++;
    }
  }
  return { total: rows.length, valid: valid.length, created, updated, rejected };
}

export async function listAccounts(q: string | undefined, limit: number, skip: number) {
  const accFilter: Record<string, unknown> = {};
  if (q) {
    const rx = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    const phones = await Phone.find({ $or: [{ phone: rx }, { operator: rx }, { label: rx }] }, { phone: 1 }).lean();
    accFilter.phone = { $in: phones.map((p) => p.phone) };
  }
  const [accounts, total] = await Promise.all([
    Account.find(accFilter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    Account.countDocuments(accFilter),
  ]);
  const phones = await Phone.find({ phone: { $in: accounts.map((a) => a.phone) } }).lean();
  const byPhone = new Map(phones.map((p) => [p.phone, p]));
  return {
    total,
    accounts: accounts.map((a) => ({
      phone: a.phone,
      operator: byPhone.get(a.phone)?.operator ?? "",
      label: byPhone.get(a.phone)?.label ?? "",
      isActive: a.isActive,
      lastUsedAt: a.lastUsedAt ? a.lastUsedAt.toISOString() : null,
      createdAt: a.createdAt.toISOString(),
      updatedAt: a.updatedAt.toISOString(),
      // never: passwordHash
    })),
  };
}

export async function deleteAccounts(phones: string[]) {
  const r = await Account.deleteMany({ phone: { $in: phones } });
  await Phone.updateMany({ phone: { $in: phones } }, { $set: { isActive: false } }); // stop matching new SMS
  return r.deletedCount ?? 0;
}
