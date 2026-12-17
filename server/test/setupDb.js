'use strict';

/**
 * Shared in-memory MongoDB for service-level tests.
 * Usage in a test file:
 *   const { connectDb, disconnectDb, clearDb } = require('../../../test/setupDb');
 *   beforeAll(connectDb); afterAll(disconnectDb); afterEach(clearDb);
 */

const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

let mongod;

async function connectDb() {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
}

async function disconnectDb() {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
}

async function clearDb() {
  const collections = await mongoose.connection.db.collections();
  await Promise.all(collections.map((collection) => collection.deleteMany({})));
}

module.exports = { connectDb, disconnectDb, clearDb };
