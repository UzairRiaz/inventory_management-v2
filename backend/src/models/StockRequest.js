import mongoose from 'mongoose';
import { addClientRequestIdIndex, clientRequestIdField } from '../utils/once.js';

const objectId = mongoose.Schema.Types.ObjectId;

/** A stock change asked for by staff. Stock only moves when it is approved. */
const stockRequestSchema = new mongoose.Schema(
  {
    organization: { type: objectId, ref: 'Organization', required: true },
    warehouse: { type: objectId, ref: 'Warehouse', required: true },
    item: { type: objectId, ref: 'Item', required: true },
    type: { type: String, enum: ['IN', 'OUT'], required: true },
    quantity: { type: Number, required: true, min: 0 },
    reason: { type: String, trim: true },
    status: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending' },
    requestedBy: { type: objectId, ref: 'User', required: true },
    requestedByName: { type: String, trim: true },
    decidedBy: { type: objectId, ref: 'User' },
    decidedByName: { type: String, trim: true },
    decidedAt: { type: Date },
    clientRequestId: clientRequestIdField,
  },
  { timestamps: true }
);

stockRequestSchema.index({ organization: 1, status: 1, createdAt: -1 });
addClientRequestIdIndex(stockRequestSchema);

export const StockRequest = mongoose.model('StockRequest', stockRequestSchema);
