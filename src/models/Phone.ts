import mongoose, { Schema } from "mongoose";

export interface IPhone {
  phone: string;
  operator: string;
  label?: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const PhoneSchema = new Schema<IPhone>(
  {
    phone: { type: String, required: true, unique: true, index: true },
    operator: { type: String, required: true, trim: true, set: (v: string) => String(v).trim().toUpperCase() },
    label: { type: String },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true }
);

export const Phone = mongoose.model<IPhone>("Phone", PhoneSchema, "phones");
