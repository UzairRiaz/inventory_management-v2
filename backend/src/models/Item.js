import mongoose from 'mongoose';
import { deletedFields } from '../utils/deleted.js';

const itemSchema = new mongoose.Schema(
  {
    organization: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Organization',
      required: true,
      index: true,
    },
    name: { type: String, required: true, trim: true },
    sku: { type: String, trim: true },
    tags: [{ type: String, trim: true }],
    // A service, such as repair or delivery, is sold like any item but never has stock.
    itemType: {
      type: String,
      enum: ['finished_good', 'raw_material', 'service'],
      default: 'finished_good',
    },
    manufacturingPrice: { type: Number, required: true, min: 0 },
    sellingPrice: { type: Number, required: true, min: 0 },
    // Warn when total stock is at or below this. Empty means no warning.
    reorderLevel: { type: Number, min: 0 },
    ...deletedFields,
  },
  { timestamps: true }
);

itemSchema.index({ organization: 1, name: 1 }, { unique: true });

export const Item = mongoose.model('Item', itemSchema);
