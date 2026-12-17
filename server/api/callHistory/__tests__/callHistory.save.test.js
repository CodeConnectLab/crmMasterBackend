'use strict';

const mongoose = require('mongoose');
const { connectDb, disconnectDb, clearDb } = require('../../../test/setupDb');
const callHistoryService = require('../callHistory.service');
const CallHistory = require('../callHistory.model');
const Lead = require('../../lead/lead.model');

const companyId = new mongoose.Types.ObjectId();
const user = {
  _id: new mongoose.Types.ObjectId(),
  companyId,
  role: 'Employee'
};

const NOW = Date.now();

/** Minimal valid mobile payload item, overridable per test. */
function callItem(overrides = {}) {
  return {
    name: 'Test Caller',
    phoneNumber: '9876543210',
    type: 'OUTGOING',
    dateTime: new Date(NOW).toISOString(),
    timestamp: String(NOW),
    duration: 60,
    simSlot: 'SIM 1',
    ...overrides
  };
}

async function seedLead(fields = {}) {
  return Lead.create({
    companyId,
    firstName: 'Lead',
    contactNumber: '+91 9876543210',
    ...fields
  });
}

beforeAll(connectDb);
afterAll(disconnectDb);
afterEach(clearDb);

describe('saveCallHistory — lead linking', () => {
  test('links a call to the lead with the same normalized number', async () => {
    const lead = await seedLead();
    const result = await callHistoryService.saveCallHistory([callItem()], user);
    expect(result.savedCount).toBe(1);
    const saved = await CallHistory.findOne({ companyId });
    expect(saved.leadId.toString()).toBe(lead._id.toString());
  });

  test('links via alternatePhone too', async () => {
    const lead = await seedLead({
      contactNumber: '1112223334',
      alternatePhone: '9876543210'
    });
    await callHistoryService.saveCallHistory([callItem()], user);
    const saved = await CallHistory.findOne({ companyId });
    expect(saved.leadId.toString()).toBe(lead._id.toString());
  });

  test('no matching lead → saved with leadId null', async () => {
    const result = await callHistoryService.saveCallHistory([callItem()], user);
    expect(result.savedCount).toBe(1);
    const saved = await CallHistory.findOne({ companyId });
    expect(saved.leadId).toBeNull();
  });

  test('does not link leads from another company', async () => {
    await Lead.create({
      companyId: new mongoose.Types.ObjectId(),
      contactNumber: '9876543210'
    });
    await callHistoryService.saveCallHistory([callItem()], user);
    const saved = await CallHistory.findOne({ companyId });
    expect(saved.leadId).toBeNull();
  });

  test('two leads with the same number → most recently updated wins', async () => {
    await seedLead();
    // Ensure a later updatedAt on the second lead.
    await new Promise((resolve) => setTimeout(resolve, 10));
    const newer = await seedLead();
    await callHistoryService.saveCallHistory([callItem()], user);
    const saved = await CallHistory.findOne({ companyId });
    expect(saved.leadId.toString()).toBe(newer._id.toString());
  });
});

describe('saveCallHistory — BOTH SIM privacy rule', () => {
  test('BOTH + lead match → stored with simUsage BOTH', async () => {
    await seedLead();
    const result = await callHistoryService.saveCallHistory(
      [callItem({ simUsage: 'BOTH' })],
      user
    );
    expect(result.savedCount).toBe(1);
    expect(result.discardedCount).toBe(0);
    const saved = await CallHistory.findOne({ companyId });
    expect(saved.simUsage).toBe('BOTH');
  });

  test('BOTH + no lead match → discarded, never stored', async () => {
    const result = await callHistoryService.saveCallHistory(
      [callItem({ simUsage: 'BOTH' })],
      user
    );
    expect(result.savedCount).toBe(0);
    expect(result.discardedCount).toBe(1);
    expect(await CallHistory.countDocuments({})).toBe(0);
  });

  test('PERSONAL / BLOCKED items are discarded even if they arrive', async () => {
    await seedLead();
    const result = await callHistoryService.saveCallHistory(
      [callItem({ simUsage: 'PERSONAL' }), callItem({ simUsage: 'BLOCKED', timestamp: String(NOW + 1) })],
      user
    );
    expect(result.savedCount).toBe(0);
    expect(result.discardedCount).toBe(2);
    expect(await CallHistory.countDocuments({})).toBe(0);
  });
});

describe('saveCallHistory — old APK compatibility (regression)', () => {
  test('old payload (no SIM fields, null name, string timestamp) still saves', async () => {
    const oldPayload = [
      {
        name: null,
        phoneNumber: '9876543210',
        type: 'INCOMING',
        dateTime: new Date(NOW).toISOString(),
        timestamp: String(NOW),
        duration: 30,
        simSlot: 'Unknown SIM'
      }
    ];
    const result = await callHistoryService.saveCallHistory(oldPayload, user);
    expect(result.savedCount).toBe(1);
    const saved = await CallHistory.findOne({ companyId });
    expect(saved.callerName).toBe('Unknown Number');
    expect(saved.simSlot).toBe('Unknown SIM');
    expect(saved.simUsage).toBeUndefined();
  });

  test('invalid rows are skipped, valid ones saved (response keeps savedCount/skippedCount)', async () => {
    const result = await callHistoryService.saveCallHistory(
      [callItem(), callItem({ type: 'NOT_A_TYPE', timestamp: String(NOW + 1) })],
      user
    );
    expect(result.savedCount).toBe(1);
    expect(result.skippedCount).toBe(1);
  });

  test('re-sending the same batch saves nothing new', async () => {
    await callHistoryService.saveCallHistory([callItem()], user);
    const again = await callHistoryService.saveCallHistory([callItem()], user);
    expect(again.savedCount).toBe(0);
    expect(await CallHistory.countDocuments({})).toBe(1);
  });
});

describe('saveCallHistory — anti-fake flags', () => {
  test('calls shorter than 10s are flagged shortCall', async () => {
    await callHistoryService.saveCallHistory([callItem({ duration: 5 })], user);
    const saved = await CallHistory.findOne({ companyId });
    expect(saved.flags.shortCall).toBe(true);
  });

  test('normal-length calls are not flagged', async () => {
    await callHistoryService.saveCallHistory([callItem({ duration: 120 })], user);
    const saved = await CallHistory.findOne({ companyId });
    expect(saved.flags.shortCall).toBe(false);
    expect(saved.flags.repeatedCall).toBe(false);
  });

  test('3+ calls to the same number within 24h are flagged repeatedCall', async () => {
    const batch = [0, 1, 2].map((i) =>
      callItem({ timestamp: String(NOW + i * 60000), dateTime: new Date(NOW + i * 60000).toISOString() })
    );
    await callHistoryService.saveCallHistory(batch, user);
    const saved = await CallHistory.find({ companyId });
    expect(saved).toHaveLength(3);
    expect(saved.every((c) => c.flags.repeatedCall)).toBe(true);
  });
});
