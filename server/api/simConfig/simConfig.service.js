'use strict';

const SimConfig = require('./simConfig.model');
const { assertCanViewUser } = require('../callHistory/callHistory.service');

/**
 * Create or replace the caller's SIM configuration.
 * Usage changes are appended to the audit trail.
 */
exports.upsertSimConfig = async (data, user) => {
  try {
    const sims = (data.sims || []).map((sim) => ({
      subscriptionId: String(sim.subscriptionId),
      slotIndex: sim.slotIndex,
      carrierName: sim.carrierName || '',
      label: sim.label || '',
      usage: sim.usage
    }));

    const existing = await SimConfig.findOne({
      companyId: user.companyId,
      userId: user._id
    });

    if (!existing) {
      const created = await SimConfig.create({
        companyId: user.companyId,
        userId: user._id,
        sims
      });
      return { sims: created.sims };
    }

    const previousUsage = new Map(
      existing.sims.map((sim) => [sim.subscriptionId, sim.usage])
    );
    const changes = sims
      .filter((sim) => {
        const old = previousUsage.get(sim.subscriptionId);
        return old && old !== sim.usage;
      })
      .map((sim) => ({
        subscriptionId: sim.subscriptionId,
        from: previousUsage.get(sim.subscriptionId),
        to: sim.usage
      }));

    existing.sims = sims;
    if (changes.length) existing.changes.push(...changes);
    await existing.save();
    return { sims: existing.sims };
  } catch (error) {
    return Promise.reject(error);
  }
};

/**
 * Get a user's SIM configuration. Without userId, returns the caller's own.
 * Role rules match call data: Admin anyone, TL own team, Employee self only.
 */
exports.getSimConfig = async ({ userId }, user) => {
  try {
    const targetUserId = userId || user._id;
    await assertCanViewUser(user, targetUserId);
    const config = await SimConfig.findOne({
      companyId: user.companyId,
      userId: targetUserId
    }).lean();
    return { sims: config ? config.sims : [] };
  } catch (error) {
    return Promise.reject(error);
  }
};
