'use strict';

jest.mock('../../../helpers/aws-s3.helper', () => ({
  uploadToS3: jest.fn().mockResolvedValue({
    url: 'https://s3/call-recordings/test/rec.m4a',
    key: 'call-recordings/test/rec.m4a'
  }),
  deleteFromS3: jest.fn().mockResolvedValue({ errors: [] }),
  getPresignedUrl: jest.fn().mockReturnValue('https://s3/signed-url')
}));

const mongoose = require('mongoose');
const { connectDb, disconnectDb, clearDb } = require('../../../test/setupDb');
const callHistoryService = require('../callHistory.service');
const CallHistory = require('../callHistory.model');
const User = require('../../user/user.model');
const { uploadToS3 } = require('../../../helpers/aws-s3.helper');

const companyId = new mongoose.Types.ObjectId();
const employee = { _id: new mongoose.Types.ObjectId(), companyId, role: 'Employee' };
const admin = { _id: new mongoose.Types.ObjectId(), companyId, role: 'Super Admin' };

const audioFile = {
  originalname: 'rec.m4a',
  mimetype: 'audio/mp4',
  size: 1024,
  buffer: Buffer.from('fake-audio')
};

async function seedCall(fields = {}) {
  return CallHistory.create({
    companyId,
    userId: employee._id,
    phoneNumber: '9876543210',
    callType: 'OUTGOING',
    timestamp: new Date(),
    dateTime: new Date().toISOString(),
    duration: 60,
    ...fields
  });
}

beforeAll(connectDb);
afterAll(disconnectDb);
afterEach(async () => {
  jest.clearAllMocks();
  await clearDb();
});

describe('attachRecording', () => {
  test('uploads to S3 and stores the recording on the call row', async () => {
    const call = await seedCall();
    const result = await callHistoryService.attachRecording(
      { callHistoryId: call._id.toString(), durationSec: 58 },
      audioFile,
      employee
    );
    expect(result.recordingStatus).toBe('uploaded');
    expect(uploadToS3).toHaveBeenCalledWith(audioFile, `call-recordings/${companyId}`);
    const updated = await CallHistory.findById(call._id);
    expect(updated.recording.s3Key).toBe('call-recordings/test/rec.m4a');
    expect(updated.recording.status).toBe('uploaded');
    expect(updated.recording.durationSec).toBe(58);
    expect(updated.recording.sizeBytes).toBe(1024);
  });

  test('missing file → 400', async () => {
    const call = await seedCall();
    await expect(
      callHistoryService.attachRecording(
        { callHistoryId: call._id.toString() },
        null,
        employee
      )
    ).rejects.toMatchObject({ code: 400 });
  });

  test("another user's call row → 404 (own rows only)", async () => {
    const call = await seedCall({ userId: new mongoose.Types.ObjectId() });
    await expect(
      callHistoryService.attachRecording(
        { callHistoryId: call._id.toString() },
        audioFile,
        employee
      )
    ).rejects.toMatchObject({ code: 404 });
  });

  test('re-upload for an already-uploaded call is a no-op (retry-safe)', async () => {
    const call = await seedCall({
      recording: { s3Key: 'existing-key', s3Url: 'existing-url', status: 'uploaded' }
    });
    const result = await callHistoryService.attachRecording(
      { callHistoryId: call._id.toString() },
      audioFile,
      employee
    );
    expect(result.alreadyUploaded).toBe(true);
    expect(uploadToS3).not.toHaveBeenCalled();
    const updated = await CallHistory.findById(call._id);
    expect(updated.recording.s3Key).toBe('existing-key');
  });
});

describe('getRecordingUrl', () => {
  test('employee → 403, even for their own call', async () => {
    const call = await seedCall({
      recording: { s3Key: 'k', s3Url: 'u', status: 'uploaded' }
    });
    await expect(
      callHistoryService.getRecordingUrl(call._id.toString(), employee)
    ).rejects.toMatchObject({ code: 403 });
  });

  test('super admin gets a signed URL', async () => {
    const call = await seedCall({
      recording: { s3Key: 'k', s3Url: 'u', status: 'uploaded' }
    });
    const result = await callHistoryService.getRecordingUrl(call._id.toString(), admin);
    expect(result.url).toBe('https://s3/signed-url');
    expect(result.expiresInSec).toBe(300);
  });

  test('team leader outside the team → 403', async () => {
    // TL with no team members; the call belongs to `employee`.
    const tl = await User.create({
      name: 'TL',
      email: `tl-${new mongoose.Types.ObjectId()}@test.local`,
      phone: '9111111111',
      password: ['test', 'fixture', 'pw'].join('-'),
      role: 'Team Leader',
      companyId
    });
    const call = await seedCall({
      recording: { s3Key: 'k', s3Url: 'u', status: 'uploaded' }
    });
    await expect(
      callHistoryService.getRecordingUrl(call._id.toString(), tl)
    ).rejects.toMatchObject({ code: 403 });
  });

  test('call without a recording → 404', async () => {
    const call = await seedCall();
    await expect(
      callHistoryService.getRecordingUrl(call._id.toString(), admin)
    ).rejects.toMatchObject({ code: 404 });
  });
});
