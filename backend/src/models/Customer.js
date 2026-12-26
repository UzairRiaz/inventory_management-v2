import mongoose from 'mongoose';
import { deletedFields } from '../utils/deleted.js';

const customerSchema = new mongoose.Schema(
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
    openingBalance: { type: Number, default: 0, min: 0 },
    // Money received above what was owed. The next credit sale uses it.
    advance: { type: Number, default: 0, min: 0 },
    isActive: { type: Boolean, default: true },
    ...deletedFields,
  },
  { timestamps: true }
);

customerSchema.index({ organization: 1, name: 1 });

export const Customer = mongoose.model('Customer', customerSchema);
