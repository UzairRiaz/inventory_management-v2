import mongoose from 'mongoose';
import { methodField } from '../utils/method.js';
import { addClientRequestIdIndex, clientRequestIdField } from '../utils/once.js';
import { voidDetailFields, voidFields } from '../utils/void.js';

/** One payment towards a purchase or a supplier entry. */
export const purchasePaymentFields = {
  amount: { type: Number, required: true },
  paidAt: { type: Date, default: Date.now },
  note: { type: String, trim: true },
  recordedBy: { type: String, trim: true },
  method: methodField,
  // Paid from our advance with the supplier. Any money is already in the cash book.
  fromAdvance: { type: Boolean },
  ledgerEntry: { type: mongoose.Schema.Types.ObjectId, ref: 'LedgerEntry' },
  clientRequestId: clientRequestIdField,
};

const purchaseSchema = new mongoose.Schema(
  {
    organization: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Organization',
      required: true,
      index: true,
    },
    warehouse: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Warehouse',
      required: true,
    },
    item: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Item',
      required: true,
    },
    purchaseCategory: {
      type: String,
      enum: ['item', 'raw_material'],
      default: 'item',
    },
    vendor: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Vendor',
    },
    quantity: { type: Number, required: true, min: 0.001 },
    unitPrice: { type: Number, default: 0, min: 0 },
    totalAmount: { type: Number, default: 0 },
    supplier: { type: String, trim: true, default: '' },
    note: { type: String, trim: true, default: '' },
    paymentType: { type: String, enum: ['cash', 'credit'], default: 'cash' },
    paidAmount: { type: Number, default: 0 },
    remainingAmount: { type: Number, default: 0 },
    purchasedAt: { type: Date, default: Date.now },
    payments: [purchasePaymentFields],
    // Kept apart from `payments` so everything that adds up payments stays correct.
    voidedPayments: [{ ...purchasePaymentFields, ...voidDetailFields }],
    clientRequestId: clientRequestIdField,
    ...voidFields,
  },
  { timestamps: true },
);

purchaseSchema.index({ organization: 1, purchasedAt: -1 });
addClientRequestIdIndex(purchaseSchema);

export const Purchase = mongoose.model('Purchase', purchaseSchema);
