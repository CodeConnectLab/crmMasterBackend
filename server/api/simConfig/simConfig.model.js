'use strict';

const mongoose = require('mongoose');

const SIM_USAGES = ['WORK', 'BOTH', 'PERSONAL', 'BLOCKED'];

/**
 * Per-user SIM configuration, sent by the mobile app.
 * WORK: all calls sync. BOTH: only lead-matched calls are stored.
 * PERSONAL/BLOCKED: calls never leave the phone.
 */
const simConfigSchema = new mongoose.Schema(
  {
    companyId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'company',
      required: true,
      index: true
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true
    },
    sims: [
      {
        // Android subscription id — stable identity of the SIM on the device.
        subscriptionId: { type: String, required: true, trim: true },
        slotIndex: { type: Number },
        carrierName: { type: String, trim: true },
        label: { type: String, trim: true },
        usage: { type: String, enum: SIM_USAGES, default: 'WORK' }
      }
    ],
    // Audit trail of usage changes (who owns the doc changed what, when).
    // Not shown anywhere yet; kept for future admin visibility.
    changes: [
      {
        subscriptionId: { type: String },
        from: { type: String, enum: SIM_USAGES },
        to: { type: String, enum: SIM_USAGES },
        at: { type: Date, default: Date.now }
      }
    ]
  },
  { timestamps: true }
);

// One config document per user.
simConfigSchema.index({ companyId: 1, userId: 1 }, { unique: true });

module.exports =
  mongoose.models.SimConfig || mongoose.model('SimConfig', simConfigSchema);
module.exports.SIM_USAGES = SIM_USAGES;
