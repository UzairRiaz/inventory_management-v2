import mongoose from 'mongoose';
import { addClientRequestIdIndex, clientRequestIdField } from '../utils/once.js';
import { voidFields } from '../utils/void.js';

const objectId = mongoose.Schema.Types.ObjectId;

/**
 * Prices offered to a customer. It changes no stock, balance or total. `sale` is set when
 * the customer agreed and a sale was made from it.
 */
const quotationSchema = new mongoose.Schema(
  {
    organization: { type: objectId, ref: 'Organization', required: true },
    customer: { type: objectId, ref: 'Customer' },
    customerName: { type: String, required: true, trim: true },
    quotedAt: { type: Date, required: true, default: Date.now },
    // The end of the last day the prices hold. Empty means no limit was given.
    validUntil: { type: Date },
    items: [
      {
        _id: false,
        item: { type: objectId, ref: 'Item', required: true },
        quantity: { type: Number, required: true, min: 0.001 },
        unitSellingPrice: { type: Number, required: true, min: 0 },
        lineSellingTotal: { type: Number, required: true, min: 0 },
      },
    ],
    discount: { type: Number, min: 0, default: 0 },
    // What the customer would pay, after the discount.
    sellingTotal: { type: Number, required: true, min: 0 },
    quotedBy: { type: String, trim: true },
    sale: { type: objectId, ref: 'Sale' },
    clientRequestId: clientRequestIdField,
    ...voidFields,
  },
  { timestamps: true }
);

quotationSchema.index({ organization: 1, quotedAt: -1 });
addClientRequestIdIndex(quotationSchema);

export const Quotation = mongoose.model('Quotation', quotationSchema);
