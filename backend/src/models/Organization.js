import mongoose from 'mongoose';

const organizationSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, unique: true },
    // Printed on bills.
    phone: { type: String, trim: true, maxlength: 60 },
    address: { type: String, trim: true, maxlength: 200 },
    billNote: { type: String, trim: true, maxlength: 200 },
    code: { type: String, required: true, trim: true, uppercase: true, unique: true },
  },
  { timestamps: true }
);

export const Organization = mongoose.model('Organization', organizationSchema);
