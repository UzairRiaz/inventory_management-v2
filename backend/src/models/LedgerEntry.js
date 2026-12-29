import mongoose from 'mongoose';
import { methodField } from '../utils/method.js';
import { addClientRequestIdIndex, clientRequestIdField } from '../utils/once.js';
import { voidFields } from '../utils/void.js';

const ledgerEntrySchema = new mongoose.Schema(
  {
    organization: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Organization',
      required: true,
      index: true,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      // Entries added later from old records have no author.
      required() {
        return this.source !== 'backfill';
      },
      index: true,
    },
    entryDate: { type: Date, required: true, default: Date.now },
    description: { type: String, required: true, trim: true },
    item: { type: mongoose.Schema.Types.ObjectId, ref: 'Item' },
    quantity: { type: Number, min: 0.001 },
    unitPrice: { type: Number, min: 0 },
    amount: { type: Number, required: true },
    type: { type: String, enum: ['credit', 'debit'], required: true },
    linkedSale: { type: mongoose.Schema.Types.ObjectId, ref: 'Sale' },
    linkedPurchase: { type: mongoose.Schema.Types.ObjectId, ref: 'Purchase' },
    // Money handed to a customer, saved with an account entry.
    linkedCustomer: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer' },
    // Money paid to or received from a supplier with a supplier entry.
    linkedVendor: { type: mongoose.Schema.Types.ObjectId, ref: 'Vendor' },
    linkedReceipt: { type: mongoose.Schema.Types.ObjectId, ref: 'Receipt' },
    // Entries saved before this field existed have no source.
    source: { type: String, enum: ['manual', 'auto', 'backfill'] },
    method: methodField,
    category: { type: String, trim: true, maxlength: 60 },
    clientRequestId: clientRequestIdField,
    ...voidFields,
  },
  { timestamps: true }
);

ledgerEntrySchema.index({ organization: 1, entryDate: -1 });
addClientRequestIdIndex(ledgerEntrySchema);

export const LedgerEntry = mongoose.model('LedgerEntry', ledgerEntrySchema);
