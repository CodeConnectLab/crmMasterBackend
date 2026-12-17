'use strict';

jest.mock('../../../helpers/aws-s3.helper', () => ({
  uploadToS3: jest.fn(),
  deleteFromS3: jest.fn().mockResolvedValue({ errors: [] })
}));

const mongoose = require('mongoose');
const { connectDb, disconnectDb, clearDb } = require('../../../test/setupDb');
const CallHistory = require('../callHistory.model');
const Company = require('../../company/company.model');
const { purgeOldCallHistory, purgeOldRecordings } = require('../purgeOldCallHistory');
const { deleteFromS3 } = require('../../../helpers/aws-s3.helper');

const userId = new mongoose.Types.ObjectId();

function daysAgo(days) {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000);
}

async function seedCall(companyId, { ageDays, recordingKey } = {}) {
  return CallHistory.create({
    companyId,
    userId,
    phoneNumber: '9876543210',
    callType: 'OUTGOING',
    timestamp: daysAgo(ageDays),
    dateTime: daysAgo(ageDays).toISOString(),
    duration: 60,
    ...(recordingKey
      ? { recording: { s3Key: recordingKey, s3Url: `https://s3/${recordingKey}`, status: 'uploaded' } }
      : {})
  });
}

let companySeq = 0;
async function seedCompany(fields = {}) {
  companySeq += 1;
  return Company.create({
    name: 'Test Co',
    // Company code max length is 10.
    code: `CO${String(companySeq).padStart(4, '0')}`,
    ...fields
  });
}

beforeAll(connectDb);
afterAll(disconnectDb);
afterEach(async () => {
  jest.clearAllMocks();
  await clearDb();
});

describe('purgeOldCallHistory (row retention, default 90 days)', () => {
  test('deletes rows older than retention, keeps recent rows', async () => {
    const companyId = new mongoose.Types.ObjectId();
    await seedCall(companyId, { ageDays: 120 });
    await seedCall(companyId, { ageDays: 5 });
    await purgeOldCallHistory();
    const remaining = await CallHistory.find({});
    expect(remaining).toHaveLength(1);
    expect(remaining[0].timestamp.getTime()).toBeGreaterThan(daysAgo(10).getTime());
  });

  test('keeps old rows that still hold a recording', async () => {
    const companyId = new mongoose.Types.ObjectId();
    await seedCall(companyId, { ageDays: 120, recordingKey: 'call-recordings/x/rec1.m4a' });
    await purgeOldCallHistory();
    expect(await CallHistory.countDocuments({})).toBe(1);
  });
});

describe('purgeOldRecordings (per-company retention)', () => {
  test('deletes recordings older than the company retention and clears the fields', async () => {
    const company = await seedCompany(); // default: 3 months
    await seedCall(company._id, { ageDays: 120, recordingKey: 'call-recordings/x/old.m4a' });
    await seedCall(company._id, { ageDays: 10, recordingKey: 'call-recordings/x/new.m4a' });

    await purgeOldRecordings();

    expect(deleteFromS3).toHaveBeenCalledWith(['call-recordings/x/old.m4a']);
    const rows = await CallHistory.find({}).sort({ timestamp: 1 });
    expect(rows[0].recording.s3Key).toBeUndefined();
    expect(rows[0].recording.status).toBe('none');
    expect(rows[1].recording.s3Key).toBe('call-recordings/x/new.m4a');
    expect(rows[1].recording.status).toBe('uploaded');
  });

  test('respects a longer per-company retention', async () => {
    const company = await seedCompany({
      subscription: { recordingRetentionMonths: 12 }
    });
    await seedCall(company._id, { ageDays: 120, recordingKey: 'call-recordings/x/kept.m4a' });

    await purgeOldRecordings();

    expect(deleteFromS3).not.toHaveBeenCalled();
    const row = await CallHistory.findOne({});
    expect(row.recording.s3Key).toBe('call-recordings/x/kept.m4a');
  });

  test('after recording purge, the row purge can delete the row', async () => {
    const company = await seedCompany();
    await seedCall(company._id, { ageDays: 120, recordingKey: 'call-recordings/x/old.m4a' });
    await purgeOldRecordings();
    await purgeOldCallHistory();
    expect(await CallHistory.countDocuments({})).toBe(0);
  });
});
