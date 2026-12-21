'use strict';

const mongoose = require('mongoose');
const { connectDb, disconnectDb, clearDb } = require('../../../test/setupDb');
const userService = require('../user.service');
const UserModel = require('../user.model');

const companyId = new mongoose.Types.ObjectId();

async function makeUser(overrides = {}) {
  return UserModel.create({
    name: 'Emp One',
    email: `emp${Math.random().toString(36).slice(2)}@test.in`,
    phone: String(Math.floor(6000000000 + Math.random() * 999999999)),
    role: 'Employee',
    companyId,
    ...overrides
  });
}

beforeAll(connectDb);
afterAll(disconnectDb);
afterEach(clearDb);

describe('appHeartbeat', () => {
  test('stores device info and sets firstSeenAt + lastSeenAt on first ping', async () => {
    const user = await makeUser();
    await userService.appHeartbeat(
      { brand: 'motorola', model: 'moto edge 50', osVersion: '16', appVersion: '1.0.1', dialerPackage: 'com.google.android.dialer', simCount: 2 },
      user
    );
    const doc = await UserModel.findById(user._id);
    expect(doc.mobileApp.brand).toBe('motorola');
    expect(doc.mobileApp.dialerPackage).toBe('com.google.android.dialer');
    expect(doc.mobileApp.simCount).toBe(2);
    expect(doc.mobileApp.firstSeenAt).toBeInstanceOf(Date);
    expect(doc.mobileApp.lastSeenAt).toBeInstanceOf(Date);
  });

  test('keeps firstSeenAt on later pings, updates lastSeenAt', async () => {
    const user = await makeUser();
    await userService.appHeartbeat({ brand: 'samsung' }, user);
    const first = await UserModel.findById(user._id);

    await userService.appHeartbeat({ appVersion: '1.0.2' }, first);
    const second = await UserModel.findById(user._id);

    expect(second.mobileApp.firstSeenAt.getTime()).toBe(first.mobileApp.firstSeenAt.getTime());
    expect(second.mobileApp.lastSeenAt.getTime()).toBeGreaterThanOrEqual(first.mobileApp.lastSeenAt.getTime());
    // earlier fields survive partial pings
    expect(second.mobileApp.brand).toBe('samsung');
    expect(second.mobileApp.appVersion).toBe('1.0.2');
  });

  test('listUsers exposes mobileApp so the web UI can show installed/active', async () => {
    const admin = await makeUser({ role: 'Super Admin' });
    const emp = await makeUser();
    await userService.appHeartbeat({ brand: 'vivo' }, emp);

    const users = await userService.listUsers({}, admin);
    const row = users.find((u) => String(u._id) === String(emp._id));
    expect(row.mobileApp.brand).toBe('vivo');
    const adminRow = users.find((u) => String(u._id) === String(admin._id));
    expect(adminRow.mobileApp?.firstSeenAt).toBeUndefined(); // not installed
  });
});
