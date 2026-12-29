import mongoose from 'mongoose';
import { methodField } from '../utils/method.js';
import { addClientRequestIdIndex, clientRequestIdField } from '../utils/once.js';
import { voidDetailFields, voidFields } from '../utils/void.js';
import { paymentFields } from './Sale.js';

const objectId = mongoose.Schema.Types.ObjectId;

/**
 * A change to what a customer owes that is not a sale or a payment. A debit makes them owe
 * more and is paid off like a credit sale, with the same payment fields. A credit makes them
 * owe less: it is added to the customer's advance, which clears what they owe.
 */
const accountEntrySchema = new mongoose.Schema(
  {
    organization: { type: objectId, ref: 'Organization', required: true },
    customer: { type: objectId, ref: 'Customer', required: true },
    customerName: { type: String, required: true, trim: true },
    type: { type: String, enum: ['debit', 'credit'], required: true },
    amount: { type: Number, required: true, min: 0.01 },
    description: { type: String, required: true, trim: true, maxlength: 200 },
    entryDate: { type: Date, required: true },
    addedBy: { type: String, trim: true },
    // Only when money was handed to the customer, which is then in the cash book too.
    method: methodField,
    ledgerEntry: { type: objectId, ref: 'LedgerEntry' },
    // Always 0 on a credit.
    amountPaid: { type: Number, required: true, min: 0, default: 0 },
    remainingAmount: { type: Number, required: true, min: 0, default: 0 },
    payments: [paymentFields],
    voidedPayments: [{ ...paymentFields, ...voidDetailFields }],
    clientRequestId: clientRequestIdField,
    ...voidFields,
  },
  { timestamps: true }
);

accountEntrySchema.index({ organization: 1, customer: 1, entryDate: -1 });
addClientRequestIdIndex(accountEntrySchema);

export const AccountEntry = mongoose.model('AccountEntry', accountEntrySchema);
