'use strict';

jest.mock('../../../helpers/aws-s3.helper', () => ({
  uploadToS3: jest.fn(),
  deleteFromS3: jest.fn(),
  getPresignedUrl: jest.fn()
}));

const mongoose = require('mongoose');
const { connectDb, disconnectDb, clearDb } = require('../../../test/setupDb');
const callHistoryService = require('../callHistory.service');
const { buildCompanyRows } = require('../dailyCallReport');
const CallHistory = require('../callHistory.model');
const Lead = require('../../lead/lead.model');
const User = require('../../user/user.model');

const companyId = new mongoose.Types.ObjectId();
const FIXTURE_PASSWORD = ['test', 'fixture', 'pw'].join('-');

let userSeq = 0;
async function seedUser(fields = {}) {
  userSeq += 1;
  return User.create({
    name: `User ${userSeq}`,
    email: `user-${new mongoose.Types.ObjectId()}@test.local`,
    phone: `91000${String(userSeq).padStart(5, '0')}`,
    password: FIXTURE_PASSWORD,
    role: 'Employee',
    companyId,
    ...fields
  });
}

function hoursAgo(hours) {
  return new Date(Date.now() - hours * 60 * 60 * 1000);
}

async function seedCall(userId, fields = {}) {
  return CallHistory.create({
    companyId,
    userId,
    phoneNumber: '9876543210',
    callType: 'OUTGOING',
    timestamp: hoursAgo(1),
    dateTime: new Date().toISOString(),
    duration: 60,
    ...fields
  });
}

beforeAll(connectDb);
afterAll(disconnectDb);
afterEach(clearDb);

describe('getLeadCalls', () => {
  test('employee sees only their own calls on the lead', async () => {
    const employee = await seedUser();
    const other = await seedUser();
    const lead = await Lead.create({ companyId, contactNumber: '9876543210' });
    await seedCall(employee._id, { leadId: lead._id });
    await seedCall(other._id, { leadId: lead._id, timestamp: hoursAgo(2) });

    const result = await callHistoryService.getLeadCalls(lead._id.toString(), employee);
    expect(result.calls).toHaveLength(1);
    expect(result.calls[0].user).toBe(employee.name);
  });

  test('admin sees all calls, with hasRecording flag', async () => {
    const admin = await seedUser({ role: 'Super Admin' });
    const employee = await seedUser();
    const lead = await Lead.create({ companyId, contactNumber: '9876543210' });
    await seedCall(employee._id, {
      leadId: lead._id,
      recording: { s3Key: 'k', s3Url: 'u', status: 'uploaded' }
    });
    await seedCall(employee._id, { leadId: lead._id, timestamp: hoursAgo(3) });

    const result = await callHistoryService.getLeadCalls(lead._id.toString(), admin);
    expect(result.calls).toHaveLength(2);
    expect(result.calls[0].hasRecording).toBe(true);
    expect(result.calls[1].hasRecording).toBe(false);
  });

  test("lead from another company → 404", async () => {
    const admin = await seedUser({ role: 'Super Admin' });
    const foreignLead = await Lead.create({
      companyId: new mongoose.Types.ObjectId(),
      contactNumber: '9876543210'
    });
    await expect(
      callHistoryService.getLeadCalls(foreignLead._id.toString(), admin)
    ).rejects.toMatchObject({ code: 404 });
  });
});

describe('missedCallReport', () => {
  test('missed call with no callback is reported; called-back one is not', async () => {
    const admin = await seedUser({ role: 'Super Admin' });
    const employee = await seedUser();
    // Missed call, never called back.
    await seedCall(employee._id, {
      callType: 'MISSED',
      phoneNumber: '1111111111',
      duration: 0,
      timestamp: hoursAgo(5)
    });
    // Missed call followed by an outgoing callback within 24h.
    await seedCall(employee._id, {
      callType: 'MISSED',
      phoneNumber: '2222222222',
      duration: 0,
      timestamp: hoursAgo(5)
    });
    await seedCall(employee._id, {
      callType: 'OUTGOING',
      phoneNumber: '2222222222',
      timestamp: hoursAgo(2)
    });

    // A rejected call too — counted separately from missed.
    await seedCall(employee._id, {
      callType: 'REJECTED',
      phoneNumber: '4444444444',
      duration: 0,
      timestamp: hoursAgo(4)
    });

    const result = await callHistoryService.missedCallReport({}, admin);
    expect(result.summary).toEqual({ missed: 2, rejected: 1, attended: 1, neverAttended: 2 });
    expect(result.calls).toHaveLength(2);
    expect(result.calls.map((c) => c.phoneNumber).sort()).toEqual(['1111111111', '4444444444']);
  });

  test('employee sees only their own missed calls', async () => {
    const employee = await seedUser();
    const other = await seedUser();
    await seedCall(employee._id, { callType: 'MISSED', duration: 0, phoneNumber: '1111111111' });
    await seedCall(other._id, { callType: 'MISSED', duration: 0, phoneNumber: '3333333333', timestamp: hoursAgo(2) });

    const result = await callHistoryService.missedCallReport({}, employee);
    expect(result.summary.missed).toBe(1);
    expect(result.calls[0].phoneNumber).toBe('1111111111');
  });

  test('includes lead name when the missed call is lead-linked', async () => {
    const admin = await seedUser({ role: 'Super Admin' });
    const employee = await seedUser();
    const lead = await Lead.create({ companyId, firstName: 'Ravi', lastName: 'Kumar', contactNumber: '1111111111' });
    await seedCall(employee._id, {
      callType: 'MISSED',
      phoneNumber: '1111111111',
      duration: 0,
      leadId: lead._id
    });
    const result = await callHistoryService.missedCallReport({}, admin);
    expect(result.calls[0].leadName).toBe('Ravi Kumar');
  });
});

describe('daily report buildCompanyRows', () => {
  test('aggregates per-employee stats with lead-linked counts', async () => {
    const employee = await seedUser();
    const lead = await Lead.create({ companyId, contactNumber: '9876543210' });
    await seedCall(employee._id, { leadId: lead._id, duration: 120 });
    await seedCall(employee._id, { callType: 'MISSED', duration: 0, timestamp: hoursAgo(2) });

    const rows = await buildCompanyRows(companyId, hoursAgo(24), new Date());
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      name: employee.name,
      calls: 2,
      connected: 1,
      missed: 1,
      leadCalls: 1,
      talkTime: '2m'
    });
  });
});
