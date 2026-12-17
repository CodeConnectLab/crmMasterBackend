/**
 * Scheduled cleanup: delete call history / call logs older than RETENTION_DAYS.
 *
 * Runs daily at 01:00 server time. Age is measured on the call `timestamp`
 * (actual call time), falling back to `createdAt` for any legacy rows that
 * predate the timestamp field.
 */
const cron = require('node-cron');
const CallHistory = require('./callHistory.model');
const Company = require('../company/company.model');
const { deleteFromS3 } = require('../../helpers/aws-s3.helper');

const RETENTION_DAYS = Number(process.env.CALL_HISTORY_RETENTION_DAYS || 90);

// Per-company default when subscription.recordingRetentionMonths is unset.
const DEFAULT_RECORDING_RETENTION_MONTHS = 3;
// Per company per run — keeps each nightly run bounded; the backlog drains daily.
const RECORDING_PURGE_BATCH = 1000;

const purgeOldCallHistory = async () => {
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - RETENTION_DAYS);

  try {
    const result = await CallHistory.deleteMany({
      // Rows still holding a recording are kept past RETENTION_DAYS; the
      // recording purge below strips the recording when the company's
      // retention ends, after which this delete picks the row up.
      'recording.s3Key': null,
      $or: [
        { timestamp: { $lt: cutoff } },
        // Legacy rows with no timestamp — fall back to createdAt.
        { timestamp: { $exists: false }, createdAt: { $lt: cutoff } },
      ],
    });
    console.log(
      `Cron Job: Deleted ${result.deletedCount} call history records older than ${RETENTION_DAYS} days (cutoff ${cutoff.toISOString()}).`
    );
  } catch (error) {
    console.error('Error purging old call history:', error);
  }
};

/**
 * Delete call recordings older than each company's
 * subscription.recordingRetentionMonths: S3 objects first, then the rows'
 * recording fields are cleared (the rows themselves follow the normal
 * call-history retention above).
 */
const purgeOldRecordings = async () => {
  try {
    const companies = await Company.find({})
      .select('_id subscription.recordingRetentionMonths')
      .lean();

    for (const company of companies) {
      const months =
        company.subscription?.recordingRetentionMonths || DEFAULT_RECORDING_RETENTION_MONTHS;
      const cutoff = new Date();
      cutoff.setMonth(cutoff.getMonth() - months);

      const rows = await CallHistory.find({
        companyId: company._id,
        timestamp: { $lt: cutoff },
        'recording.s3Key': { $ne: null },
      })
        .select('_id recording.s3Key')
        .limit(RECORDING_PURGE_BATCH)
        .lean();
      if (!rows.length) continue;

      const { errors } = await deleteFromS3(rows.map((r) => r.recording.s3Key));
      const failedKeys = new Set(errors.map((e) => e.Key));
      const cleanableIds = rows
        .filter((r) => !failedKeys.has(r.recording.s3Key))
        .map((r) => r._id);

      if (cleanableIds.length) {
        await CallHistory.updateMany(
          { _id: { $in: cleanableIds } },
          {
            $set: { 'recording.status': 'none' },
            $unset: { 'recording.s3Key': '', 'recording.s3Url': '' },
          }
        );
      }
      console.log(
        `Cron Job: Purged ${cleanableIds.length} recordings for company ${company._id} (retention ${months} months${failedKeys.size ? `, ${failedKeys.size} S3 errors` : ''}).`
      );
    }
  } catch (error) {
    console.error('Error purging old recordings:', error);
  }
};

const runCallHistoryPurge = async () => {
  // Recordings first, so rows whose recordings just expired can be deleted
  // by the row purge on the next run.
  await purgeOldRecordings();
  await purgeOldCallHistory();
};

const initCallHistoryPurgeCron = () => {
  // Daily at 01:00. NOTE: runs on every PM2 instance — keep this app at a
  // single instance, or move crons to a dedicated process before scaling out.
  cron.schedule('0 1 * * *', runCallHistoryPurge);
  console.log(
    `Call history purge cron scheduled (daily 01:00, row retention ${RETENTION_DAYS} days, per-company recording retention).`
  );
};

module.exports = {
  initCallHistoryPurgeCron,
  purgeOldCallHistory,
  purgeOldRecordings,
};
