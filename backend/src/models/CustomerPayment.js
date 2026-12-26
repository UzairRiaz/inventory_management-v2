import mongoose from 'mongoose';
import { methodField } from '../utils/method.js';
import { addClientRequestIdIndex, clientRequestIdField } from '../utils/once.js';
import { voidFields } from '../utils/void.js';

const customerPaymentSchema = new mongoose.Schema(
  {
    organization: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Organization',
      required: true,
      index: true,
    },
    customer: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Customer',
      required: true,
      index: true,
    },
    customerName: { type: String, required: true, trim: true },
    amount: { type: Number, required: true, min: 0.01 },
    note: { type: String, trim: true },
    paidAt: { type: Date, default: Date.now, index: true },
    receivedBy: { type: String, trim: true },
    openingBalanceBefore: { type: Number, required: true, min: 0 },
    openingBalanceAfter: { type: Number, required: true, min: 0 },
    method: methodField,
    fromAdvance: { type: Boolean },
    ledgerEntry: { type: mongoose.Schema.Types.ObjectId, ref: 'LedgerEntry' },
    receipt: { type: mongoose.Schema.Types.ObjectId, ref: 'Receipt' },
    clientRequestId: clientRequestIdField,
    ...voidFields,
  },
  { timestamps: true }
);

customerPaymentSchema.index({ organization: 1, paidAt: -1 });
addClientRequestIdIndex(customerPaymentSchema);

export const CustomerPayment = mongoose.model('CustomerPayment', customerPaymentSchema);
