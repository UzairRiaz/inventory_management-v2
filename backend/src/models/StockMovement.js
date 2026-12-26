import mongoose from 'mongoose';

const objectId = mongoose.Schema.Types.ObjectId;

/** One line of stock history. `balance` is the quantity in that warehouse afterwards. */
const stockMovementSchema = new mongoose.Schema(
  {
    organization: { type: objectId, ref: 'Organization', required: true },
    warehouse: { type: objectId, ref: 'Warehouse', required: true },
    item: { type: objectId, ref: 'Item', required: true },
    delta: { type: Number, required: true },
    balance: { type: Number, required: true },
    reason: {
      type: String,
      enum: ['opening', 'purchase', 'purchase_void', 'sale', 'sale_edit', 'sale_void', 'adjustment', 'request'],
      required: true,
    },
    reference: { type: objectId },
    note: { type: String, trim: true },
    by: { type: String, trim: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

stockMovementSchema.index({ organization: 1, item: 1, createdAt: -1 });

export const StockMovement = mongoose.model('StockMovement', stockMovementSchema);
