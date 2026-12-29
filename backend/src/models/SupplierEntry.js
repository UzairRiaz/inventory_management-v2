import mongoose from 'mongoose';
import { methodField } from '../utils/method.js';
import { addClientRequestIdIndex, clientRequestIdField } from '../utils/once.js';
import { voidFields } from '../utils/void.js';
import { purchasePaymentFields } from './Purchase.js';

const objectId = mongoose.Schema.Types.ObjectId;

/**
 * A change to what we owe a supplier that is not a purchase. A credit makes us owe more and is
 * paid off like a credit purchase, with the same payment fields. A debit makes us owe less: it
 * is added to our advance with the supplier, which clears what we owe.
 */
const supplierEntrySchema = new mongoose.Schema(
  {
    organization: { type: objectId, ref: 'Organization', required: true },
    vendor: { type: objectId, ref: 'Vendor', required: true },
    supplier: { type: String, required: true, trim: true },
    type: { type: String, enum: ['debit', 'credit'], required: true },
    amount: { type: Number, required: true, min: 0.01 },
    description: { type: String, required: true, trim: true, maxlength: 200 },
    entryDate: { type: Date, required: true },
    addedBy: { type: String, trim: true },
    // Only when money changed hands, which is then in the cash book too.
    method: methodField,
    ledgerEntry: { type: objectId, ref: 'LedgerEntry' },
    // Always 0 on a debit.
    paidAmount: { type: Number, required: true, min: 0, default: 0 },
    remainingAmount: { type: Number, required: true, min: 0, default: 0 },
    payments: [purchasePaymentFields],
    clientRequestId: clientRequestIdField,
    ...voidFields,
  },
  { timestamps: true }
);

supplierEntrySchema.index({ organization: 1, vendor: 1, entryDate: -1 });
addClientRequestIdIndex(supplierEntrySchema);

export const SupplierEntry = mongoose.model('SupplierEntry', supplierEntrySchema);
