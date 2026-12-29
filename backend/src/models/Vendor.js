import mongoose from 'mongoose';
import { deletedFields } from '../utils/deleted.js';

const vendorSchema = new mongoose.Schema(
  {
    organization: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Organization',
      required: true,
      index: true,
    },
    name: { type: String, required: true, trim: true },
    phone: { type: String, trim: true },
    email: { type: String, trim: true, lowercase: true },
    address: { type: String, trim: true },
    // What we gave or are owed above what we owe. The next unpaid purchase uses it.
    advance: { type: Number, default: 0, min: 0 },
    isActive: { type: Boolean, default: true },
    ...deletedFields,
  },
  { timestamps: true },
);

vendorSchema.index({ organization: 1, name: 1 });

export const Vendor = mongoose.model('Vendor', vendorSchema);
