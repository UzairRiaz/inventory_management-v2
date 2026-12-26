import mongoose from 'mongoose';
import { methodField } from '../utils/method.js';
import { addClientRequestIdIndex, clientRequestIdField } from '../utils/once.js';
import { voidFields } from '../utils/void.js';

const objectId = mongoose.Schema.Types.ObjectId;

/**
 * Money a customer handed over once, and how it was split. Each part is also saved as
 * a sale payment or an opening balance payment, which remain the source of balances.
 */
const receiptSchema = new mongoose.Schema(
  {
    organization: { type: objectId, ref: 'Organization', required: true },
    customer: { type: objectId, ref: 'Customer', required: true },
    customerName: { type: String, required: true, trim: true },
    amount: { type: Number, required: true, min: 0.01 },
    paidAt: { type: Date, required: true },
    note: { type: String, trim: true },
    receivedBy: { type: String, trim: true },
    allocations: [
      {
        _id: false,
        kind: { type: String, enum: ['opening', 'sale', 'advance'], required: true },
        sale: { type: objectId, ref: 'Sale' },
        amount: { type: Number, required: true, min: 0.01 },
      },
    ],
    method: methodField,
    ledgerEntry: { type: objectId, ref: 'LedgerEntry' },
    clientRequestId: clientRequestIdField,
    ...voidFields,
  },
  { timestamps: true }
);

receiptSchema.index({ organization: 1, customer: 1, paidAt: -1 });
addClientRequestIdIndex(receiptSchema);

export const Receipt = mongoose.model('Receipt', receiptSchema);
