import mongoose, { Schema } from "mongoose";
const AccountSchema = new Schema({
    phone: { type: String, required: true, unique: true, index: true },
    passwordHash: { type: String, required: true },
    isActive: { type: Boolean, default: true },
    lastUsedAt: { type: Date, default: null },
}, { timestamps: true });
export const Account = mongoose.model("Account", AccountSchema, "accounts");
