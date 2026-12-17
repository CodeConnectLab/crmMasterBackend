/**
 * Migration Script: Backfill normalized phone fields on leads
 *
 * Sets contactNumberNorm / alternatePhoneNorm (last-10-digit forms) on every
 * lead that doesn't have them yet. New/updated leads get these from the
 * lead.model.js hooks; this is a one-time catch-up for existing rows.
 *
 * Safe to re-run: it only touches leads missing contactNumberNorm.
 *
 * Usage: node server/migrations/backfill-phone-norm.js
 */

const mongoose = require('mongoose');
const path = require('path');

require('dotenv').config({ path: path.join(__dirname, '../config/.env') });

const { last10 } = require('../utility/phone');

const MONGODB_URI = process.env.MONGODB_URI || process.env.MONGO_URI;
const BATCH_SIZE = 500;

async function runMigration() {
  console.log('Starting phone-norm backfill...');
  await mongoose.connect(MONGODB_URI);

  // Use the raw collection: no hooks, no validation, just the two new fields.
  const leads = mongoose.connection.collection('leads');

  let totalUpdated = 0;
  // Leads already backfilled (or written by the new hooks) are skipped.
  const query = { contactNumberNorm: { $exists: false } };

  for (;;) {
    const batch = await leads
      .find(query, { projection: { _id: 1, contactNumber: 1, alternatePhone: 1 } })
      .limit(BATCH_SIZE)
      .toArray();
    if (batch.length === 0) break;

    const ops = batch.map((lead) => ({
      updateOne: {
        filter: { _id: lead._id },
        update: {
          $set: {
            contactNumberNorm: last10(lead.contactNumber),
            alternatePhoneNorm: last10(lead.alternatePhone),
          },
        },
      },
    }));
    const result = await leads.bulkWrite(ops, { ordered: false });
    totalUpdated += result.modifiedCount;
    console.log(`...updated ${totalUpdated} leads so far`);
  }

  console.log(`Done. Backfilled ${totalUpdated} leads.`);
  await mongoose.disconnect();
}

runMigration().catch((error) => {
  console.error('Backfill failed:', error);
  process.exit(1);
});
