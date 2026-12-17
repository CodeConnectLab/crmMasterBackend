'use strict';

const mongoose = require('mongoose');
const { connectDb, disconnectDb, clearDb } = require('../../../test/setupDb');
const simConfigService = require('../simConfig.service');
const SimConfig = require('../simConfig.model');

const companyId = new mongoose.Types.ObjectId();
const employee = { _id: new mongoose.Types.ObjectId(), companyId, role: 'Employee' };
const otherEmployee = { _id: new mongoose.Types.ObjectId(), companyId, role: 'Employee' };

const TWO_SIMS = [
  { subscriptionId: 1, slotIndex: 0, carrierName: 'Airtel', usage: 'WORK' },
  { subscriptionId: 2, slotIndex: 1, carrierName: 'Jio', usage: 'PERSONAL' }
];

beforeAll(connectDb);
afterAll(disconnectDb);
afterEach(clearDb);

describe('upsertSimConfig', () => {
  test('creates the config on first save (subscriptionId stored as string)', async () => {
    const result = await simConfigService.upsertSimConfig({ sims: TWO_SIMS }, employee);
    expect(result.sims).toHaveLength(2);
    const doc = await SimConfig.findOne({ userId: employee._id });
    expect(doc.sims[0].subscriptionId).toBe('1');
    expect(doc.sims[1].usage).toBe('PERSONAL');
    expect(doc.changes).toHaveLength(0);
  });

  test('usage change is recorded in the audit trail', async () => {
    await simConfigService.upsertSimConfig({ sims: TWO_SIMS }, employee);
    const updated = TWO_SIMS.map((sim) =>
      sim.subscriptionId === 2 ? { ...sim, usage: 'WORK' } : sim
    );
    await simConfigService.upsertSimConfig({ sims: updated }, employee);

    const doc = await SimConfig.findOne({ userId: employee._id });
    expect(doc.changes).toHaveLength(1);
    expect(doc.changes[0]).toMatchObject({
      subscriptionId: '2',
      from: 'PERSONAL',
      to: 'WORK'
    });
  });

  test('saving the same config again records no change', async () => {
    await simConfigService.upsertSimConfig({ sims: TWO_SIMS }, employee);
    await simConfigService.upsertSimConfig({ sims: TWO_SIMS }, employee);
    const doc = await SimConfig.findOne({ userId: employee._id });
    expect(doc.changes).toHaveLength(0);
  });
});

describe('getSimConfig', () => {
  test('returns own config by default', async () => {
    await simConfigService.upsertSimConfig({ sims: TWO_SIMS }, employee);
    const result = await simConfigService.getSimConfig({}, employee);
    expect(result.sims).toHaveLength(2);
  });

  test('returns empty sims when no config saved yet', async () => {
    const result = await simConfigService.getSimConfig({}, employee);
    expect(result.sims).toEqual([]);
  });

  test("employee requesting another user's config → 403", async () => {
    await expect(
      simConfigService.getSimConfig({ userId: otherEmployee._id.toString() }, employee)
    ).rejects.toMatchObject({ code: 403 });
  });

  test('super admin can read any config in the company', async () => {
    await simConfigService.upsertSimConfig({ sims: TWO_SIMS }, employee);
    const admin = { _id: new mongoose.Types.ObjectId(), companyId, role: 'Super Admin' };
    const result = await simConfigService.getSimConfig(
      { userId: employee._id.toString() },
      admin
    );
    expect(result.sims).toHaveLength(2);
  });
});
