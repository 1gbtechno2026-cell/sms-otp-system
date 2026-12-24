import mongoose, { Schema } from "mongoose";

export interface IOtpMessage {
  sender: string;
  recipient: string;
  operator: string;
  message: string;
  otp: string | null;
  card_last4: string | null;
  amount: string | null;
  /** Which parser read this SMS: a bank name or "generic". */
  parser: string;
  matched: boolean;
  complete_message: string;
  received_at: Date;
  /** Only set when WEBHOOK_DEDUPE=true. */
  raw_hash?: string;
}

const OtpMessageSchema = new Schema<IOtpMessage>({
  sender: { type: String, default: "" },
  recipient: { type: String, default: "" },
  operator: { type: String, default: "" },
  message: { type: String, required: true },
  otp: { type: String, default: null }, // string: leading zeros must survive
  card_last4: { type: String, default: null },
  amount: { type: String, default: null }, // string: "152.00"
  parser: { type: String, default: "generic" },
  matched: { type: Boolean, default: false },
  complete_message: { type: String, default: "" },
  received_at: { type: Date, default: Date.now },
  raw_hash: { type: String },
});

OtpMessageSchema.index({ received_at: -1 });
OtpMessageSchema.index({ recipient: 1, received_at: -1 });
OtpMessageSchema.index({ operator: 1, received_at: -1 });
// Opt-in dedupe: unique only among docs that actually carry a raw_hash (i.e. when WEBHOOK_DEDUPE=true).
OtpMessageSchema.index({ raw_hash: 1 }, { unique: true, partialFilterExpression: { raw_hash: { $type: "string" } } });

export const OtpMessage = mongoose.model<IOtpMessage>("OtpMessage", OtpMessageSchema, "otp_messages");
