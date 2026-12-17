
const mongoose = require('mongoose');

const callHistorySchema = new mongoose.Schema({
  companyId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'company',
    required: true,
    index: true
  },
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true
  },
  callType: {
    type: String,
  },
  rawType: {
    type: Number,
   // required: true
  },
  callerName: {
    type: String,
    //required: true,
    trim: true
  },
  phoneNumber: {
    type: String,
   // required: true,
    trim: true
  },
  timestamp: {
    type: Date,
    required: true
  },
  dateTime: {
    type: String,
    required: true
  },
  duration: {
    type: Number,
    required: true,
    default: 0
  },
  // ---- Smart Call Tracking (Phase 1). All optional: old APKs don't send them. ----
  // Lead this call was matched to (by normalized number) at save time.
  leadId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Lead',
    default: null,
    index: true
  },
  // Human label from the device ("SIM 1", carrier name, "Unknown SIM").
  simSlot: {
    type: String,
    trim: true
  },
  // Stable Android subscription id of the SIM the call was made on.
  simSubscriptionId: {
    type: String,
    trim: true
  },
  // Mode the SIM was in when saved. BOTH rows are only stored when lead-matched;
  // PERSONAL/BLOCKED calls are never stored at all.
  simUsage: {
    type: String,
    enum: ['WORK', 'BOTH']
  },
  // Call recording stored on S3 (uploaded by the mobile app).
  recording: {
    s3Key: { type: String },
    s3Url: { type: String },
    durationSec: { type: Number },
    sizeBytes: { type: Number },
    status: {
      type: String,
      enum: ['none', 'pending', 'uploaded', 'not_found'],
      default: 'none'
    }
  },
  // Anti-fake signals computed at save time.
  flags: {
    shortCall: { type: Boolean, default: false },
    repeatedCall: { type: Boolean, default: false }
  },
  createdAt: {
    type: Date,
    default: Date.now
  },
  updatedAt: {
    type: Date,
    default: Date.now
  }
});

// Compound index for preventing duplicates
callHistorySchema.index(
  {
    companyId: 1,
    userId: 1,
    phoneNumber: 1,
    timestamp: 1,
    callType: 1
  },
  { unique: true }
);
// Date-range scans used by reports and the retention purge.
callHistorySchema.index({ companyId: 1, timestamp: -1 });
callHistorySchema.index({ userId: 1, timestamp: -1 });

module.exports = mongoose.models.CallHistory || mongoose.model('CallHistory', callHistorySchema);

