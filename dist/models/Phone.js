import mongoose, { Schema } from "mongoose";
const PhoneSchema = new Schema({
    phone: { type: String, required: true, unique: true, index: true },
    operator: { type: String, required: true, trim: true, set: (v) => String(v).trim().toUpperCase() },
    label: { type: String },
    isActive: { type: Boolean, default: true },
}, { timestamps: true });
export const Phone = mongoose.model("Phone", PhoneSchema, "phones");
