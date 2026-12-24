import mongoose, { Schema } from "mongoose";
import { config } from "../config.js";
const RawMessageLogSchema = new Schema({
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
export const RawMessageLog = mongoose.model("RawMessageLog", RawMessageLogSchema, "raw_message_logs");
