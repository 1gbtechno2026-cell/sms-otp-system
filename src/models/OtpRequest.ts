import mongoose, { Schema, Types } from "mongoose";

export interface IOtpRequest {
  tokenHash: string;
  phone: string;
  ip: string;
  status: "waiting" | "received" | "expired";
  started_at: Date;
  /** OTPs received at/after this instant are eligible (started_at minus the lookback). */
  since_at: Date;
  expires_at: Date;
  consumed_at: Date | null;
  otp_message_id: Types.ObjectId | null;
  created_at: Date;
}

const OtpRequestSchema = new Schema<IOtpRequest>({
  tokenHash: { type: String, required: true, unique: true },
  phone: { type: String, required: true, index: true },
  ip: String,
  status: { type: String, default: "waiting" },
  started_at: Date,
  since_at: Date,
  expires_at: Date,
  consumed_at: { type: Date, default: null },
  otp_message_id: { type: Schema.Types.ObjectId, default: null },
  created_at: { type: Date, default: Date.now },
});
// One OTP row can be handed out once, ever — even if two lookups race for it.
OtpRequestSchema.index({ otp_message_id: 1 }, { unique: true, partialFilterExpression: { otp_message_id: { $type: "objectId" } } });
// Kept 7 days as an audit trail of who asked for what (never stores the OTP value).
OtpRequestSchema.index({ created_at: 1 }, { expireAfterSeconds: 7 * 86400 });

export const OtpRequest = mongoose.model<IOtpRequest>("OtpRequest", OtpRequestSchema, "otp_requests");
