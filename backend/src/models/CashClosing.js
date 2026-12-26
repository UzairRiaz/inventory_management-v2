import mongoose from 'mongoose';
import { addClientRequestIdIndex, clientRequestIdField } from '../utils/once.js';

const amount = { type: Number, required: true, default: 0 };

/** One count of the cash drawer. Each one starts from what the last one left inside. */
const cashClosingSchema = new mongoose.Schema(
  {
    organization: { type: mongoose.Schema.Types.ObjectId, ref: 'Organization', required: true },
    countedAt: { type: Date, required: true },
    previous: { countedAt: Date, left: Number },
    cashIn: amount,
    cashOut: amount,
    // Empty on the first count, which has nothing to compare with.
    expected: { type: Number },
    counted: { ...amount, min: 0 },
    difference: amount,
    takenOut: { ...amount, min: 0 },
    left: { ...amount, min: 0 },
    note: { type: String, trim: true, maxlength: 500 },
    countedBy: { type: String, trim: true },
    clientRequestId: clientRequestIdField,
  },
  { timestamps: true }
);

cashClosingSchema.index({ organization: 1, countedAt: -1 });
addClientRequestIdIndex(cashClosingSchema);

export const CashClosing = mongoose.model('CashClosing', cashClosingSchema);
