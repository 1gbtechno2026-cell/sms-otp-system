import mongoose, { Schema } from "mongoose";

/** Credentials for a phone. The password is stored only as a one-way scrypt hash. */
export interface IAccount {
  phone: string;
  passwordHash: string;
  isActive: boolean;
  lastUsedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const AccountSchema = new Schema<IAccount>(
  {
    phone: { type: String, required: true, unique: true, index: true },
    passwordHash: { type: String, required: true },
    isActive: { type: Boolean, default: true },
    lastUsedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

export const Account = mongoose.model<IAccount>("Account", AccountSchema, "accounts");
