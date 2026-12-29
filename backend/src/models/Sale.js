import mongoose from 'mongoose';
import { methodField } from '../utils/method.js';
import { addClientRequestIdIndex, clientRequestIdField } from '../utils/once.js';
import { voidDetailFields, voidFields } from '../utils/void.js';

const saleLineSchema = new mongoose.Schema(
  {
    item: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Item',
      required: true,
    },
    quantity: { type: Number, required: true, min: 0.001 },
    unitManufacturingPrice: { type: Number, required: true, min: 0 },
    unitSellingPrice: { type: Number, required: true, min: 0 },
    lineManufacturingTotal: { type: Number, required: true, min: 0 },
    lineSellingTotal: { type: Number, required: true, min: 0 },
    lineProfit: { type: Number, required: true },
  },
  { _id: false }
);

/** One payment towards a sale or an account entry. */
export const paymentFields = {
  amount: { type: Number, required: true, min: 0 },
  paidAt: { type: Date, default: Date.now },
  note: { type: String, trim: true },
  receivedBy: { type: String, trim: true },
  method: methodField,
  // Paid from money the customer gave earlier, which is already in the cash book.
  fromAdvance: { type: Boolean },
  ledgerEntry: { type: mongoose.Schema.Types.ObjectId, ref: 'LedgerEntry' },
  receipt: { type: mongoose.Schema.Types.ObjectId, ref: 'Receipt' },
  clientRequestId: clientRequestIdField,
};

const saleSchema = new mongoose.Schema(
  {
    organization: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Organization',
      required: true,
      index: true,
    },
    // Where the goods came from. Empty when only services were sold.
    warehouse: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Warehouse',
    },
    customer: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Customer',
    },
    customerName: { type: String, required: true, trim: true },
    // The quotation this sale was made from.
    quotation: { type: mongoose.Schema.Types.ObjectId, ref: 'Quotation' },
    soldAt: { type: Date, required: true, default: Date.now },
    items: { type: [saleLineSchema], validate: [(v) => v.length > 0, 'At least one item is required'] },
    paymentType: { type: String, enum: ['cash', 'credit'], default: 'cash' },
    amountPaid: { type: Number, required: true, min: 0, default: 0 },
    remainingAmount: { type: Number, required: true, min: 0, default: 0 },
    payments: [paymentFields],
    // Kept apart from `payments` so everything that adds up payments stays correct.
    voidedPayments: [{ ...paymentFields, ...voidDetailFields }],
    manufacturingTotal: { type: Number, required: true, min: 0 },
    // Taken off the whole bill. `sellingTotal` is what the customer pays, after it.
    discount: { type: Number, min: 0, default: 0 },
    sellingTotal: { type: Number, required: true, min: 0 },
    profit: { type: Number, required: true },
    clientRequestId: clientRequestIdField,
    ...voidFields,
  },
  { timestamps: true }
);

saleSchema.index({ organization: 1, soldAt: -1 });
saleSchema.index({ organization: 1, customer: 1, soldAt: -1 });
addClientRequestIdIndex(saleSchema);

export const Sale = mongoose.model('Sale', saleSchema);
