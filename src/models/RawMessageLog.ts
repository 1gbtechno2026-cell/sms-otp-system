import mongoose, { Schema, Types } from "mongoose";
import { config } from "../config.js";

export type RawLogOutcome = "received" | "stored" | "unmatched_phone" | "bad_payload" | "error";

export interface IRawMessageLog {
  received_at: Date;
  path: string;
  method: string;
  ip: string;
  headers: Record<string, string>;
  /** The payload exactly as received (JSON text, or the raw text when it was not valid JSON). Capped. */
  body: string | null;
  outcome: RawLogOutcome;
  http_status: number | null;
  error: string | null;
  parsed: { sender: string; recipient: string; matched: boolean; operator: string; has_otp: boolean; parser?: string } | null;
  otp_message_id: Types.ObjectId | null;
  duration_ms: number | null;
}

const RawMessageLogSchema = new Schema<IRawMessageLog>({
  received_at: { type: Date, default: Date.now },
  path: String,
  method: String,
  ip: String,
  headers: { type: Schema.Types.Mixed, default: {} },
  body: { type: String, default: null },
  outcome: { type: String, default: "received" },
  http_status: { type: Number, default: null },
  error: { type: String, default: null },
  parsed: { type: Schema.Types.Mixed, default: null },
  otp_message_id: { type: Schema.Types.ObjectId, default: null },
  duration_ms: { type: Number, default: null },
});

RawMessageLogSchema.index({ received_at: -1 });
RawMessageLogSchema.index({ outcome: 1, received_at: -1 });
RawMessageLogSchema.index({ "parsed.recipient": 1, received_at: -1 });
// Raw bodies contain OTPs, so they expire. RAW_LOG_TTL_DAYS=0 keeps them forever.
if (config.rawLogTtlDays > 0) {
  RawMessageLogSchema.index({ received_at: 1 }, { expireAfterSeconds: Math.round(config.rawLogTtlDays * 86400), name: "ttl_received_at" });
}

export const RawMessageLog = mongoose.model<IRawMessageLog>("RawMessageLog", RawMessageLogSchema, "raw_message_logs");
