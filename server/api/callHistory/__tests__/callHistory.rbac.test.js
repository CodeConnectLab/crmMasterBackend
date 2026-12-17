'use strict';

const mongoose = require('mongoose');
const { connectDb, disconnectDb, clearDb } = require('../../../test/setupDb');
const callHistoryService = require('../callHistory.service');
const User = require('../../user/user.model');

const companyId = new mongoose.Types.ObjectId();

// Dummy test-fixture credential, not a real secret.
const FIXTURE_PASSWORD = ['test', 'fixture', 'pw'].join('-');

let userSeq = 0;
async function seedUser(fields = {}) {
  userSeq += 1;
  return User.create({
    name: 'Test User',
    email: `user-${new mongoose.Types.ObjectId()}@test.local`,
    // User model has a unique index on phone — keep each one distinct.
    phone: `90000${String(userSeq).padStart(5, '0')}`,
    password: FIXTURE_PASSWORD,
    role: 'Employee',
    companyId,
    ...fields
  });
}

beforeAll(connectDb);
afterAll(disconnectDb);
afterEach(clearDb);

describe('assertCanViewUser (Phase 0 regression)', () => {
  test('employee viewing their own data is allowed', async () => {
    const employee = await seedUser();
    await expect(
      callHistoryService.assertCanViewUser(employee, employee._id)
    ).resolves.toBeUndefined();
  });

  test('employee viewing another user → 403', async () => {
    const employee = await seedUser();
    const other = await seedUser();
    await expect(
      callHistoryService.assertCanViewUser(employee, other._id)
    ).rejects.toMatchObject({ code: 403 });
  });

  test('team leader can view own team member', async () => {
    const tl = await seedUser({ role: 'Team Leader' });
    const member = await seedUser({ assignedTL: tl._id });
    await expect(
      callHistoryService.assertCanViewUser(tl, member._id)
    ).resolves.toBeUndefined();
  });

  test('team leader cannot view a user outside their team → 403', async () => {
    const tl = await seedUser({ role: 'Team Leader' });
    const outsider = await seedUser();
    await expect(
      callHistoryService.assertCanViewUser(tl, outsider._id)
    ).rejects.toMatchObject({ code: 403 });
  });

  test('super admin can view anyone', async () => {
    const admin = await seedUser({ role: 'Super Admin' });
    const other = await seedUser();
    await expect(
      callHistoryService.assertCanViewUser(admin, other._id)
    ).resolves.toBeUndefined();
  });
});

describe('getCallList role scoping', () => {
  test('employee requesting another userId → 403', async () => {
    const employee = await seedUser();
    const other = await seedUser();
    await expect(
      callHistoryService.getCallList(
        { startDate: '2026-01-01', endDate: '2026-12-31', userId: other._id.toString() },
        {},
        employee
      )
    ).rejects.toMatchObject({ code: 403 });
  });
});
