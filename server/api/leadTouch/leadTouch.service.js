const mongoose = require('mongoose');
const { Types } = mongoose;
const LeadTouch = require('./leadTouch.model');
const Lead = require('../lead/lead.model');
const User = require('../user/user.model');
const userRoles = require('../../config/constants/userRoles');

/**
 * Visibility check — an employee can only touch leads assigned to them; a TL
 * can touch their own + their team's; Super Admin can touch any company lead.
 * Mirrors lead.service.userCanAccessLeadDoc but is duplicated here to avoid
 * circular requires.
 */
async function userCanAccessLead(lead, user) {
  if (!lead || !user?.companyId) return false;
  if (lead.companyId?.toString?.() !== user.companyId.toString()) return false;
  if (user.role === userRoles.SUPER_ADMIN) return true;

  const agentId =
    lead.assignedAgent && lead.assignedAgent._id
      ? lead.assignedAgent._id
      : lead.assignedAgent;

  if (user.role === userRoles.USER) {
    return !!agentId && agentId.toString() === user._id.toString();
  }
  if (user.role === userRoles.TEAM_ADMIN) {
    if (!agentId) return false;
    if (agentId.toString() === user._id.toString()) return true;
    const isTeamMember = await User.exists({
      _id: agentId,
      assignedTL: user._id,
    });
    return !!isTeamMember;
  }
  return false;
}

/**
 * Record a touch (tap on Call / WhatsApp / Email / SMS).
 *
 * Idempotent on clientNonce so an offline mobile queue flushing the same touch
 * twice will return the existing row instead of creating a duplicate.
 *
 * Also bumps Lead.lastTouchAt for the heat-map and quick-filter use cases.
 */
exports.recordTouch = async (leadId, payload, user) => {
  const { channel, source, intentAt, clientNonce, meta = {} } = payload;

  const lead = await Lead.findOne({ _id: leadId, companyId: user.companyId })
    .select('_id companyId assignedAgent')
    .lean();

  if (!lead) {
    throw { code: 404, message: 'Lead not found' };
  }
  if (!(await userCanAccessLead(lead, user))) {
    throw { code: 404, message: 'Lead not found' };
  }

  // Idempotency: same user + nonce -> return existing.
  if (clientNonce) {
    const existing = await LeadTouch.findOne({
      companyId: user.companyId,
      userId: user._id,
      clientNonce,
    }).lean();
    if (existing) {
      return { touch: existing, deduplicated: true };
    }
  }

  let touch;
  try {
    touch = await LeadTouch.create({
      companyId: user.companyId,
      leadId: lead._id,
      userId: user._id,
      channel,
      source,
      intentAt: intentAt ? new Date(intentAt) : new Date(),
      clientNonce: clientNonce || undefined,
      meta,
    });
  } catch (err) {
    // Duplicate-key race: someone won the insert with the same nonce — fetch & return it.
    if (err && err.code === 11000 && clientNonce) {
      const existing = await LeadTouch.findOne({
        companyId: user.companyId,
        userId: user._id,
        clientNonce,
      }).lean();
      if (existing) return { touch: existing, deduplicated: true };
    }
    throw err;
  }

  // Denormalize a quick pointer to Lead so list views can show "last touched".
  await Lead.updateOne(
    { _id: lead._id },
    { $max: { lastTouchAt: touch.serverTs } }
  );

  return { touch, deduplicated: false };
};

/**
 * Find the most-recent open touch by this user for this lead within the
 * engagement window. Used by lead.service to link a comment update back to
 * its triggering tap so we can grade engagement as "Verified" vs "Low confidence".
 *
 * @param {number} windowMs default 30 min
 */
exports.findOpenTouchForEngagement = async (
  { companyId, userId, leadId, clientNonce },
  windowMs = 30 * 60 * 1000
) => {
  const since = new Date(Date.now() - windowMs);

  // Prefer explicit nonce match (mobile flow passes it through QuickUpdate).
  // Also enforce lead + window check to close the loophole where any old nonce
  // from a different lead could match.
  if (clientNonce) {
    const byNonce = await LeadTouch.findOne({
      companyId,
      userId,
      clientNonce,
      leadId,
      serverTs: { $gte: since },
    });
    if (byNonce) return byNonce;
  }

  return LeadTouch.findOne({
    companyId,
    userId,
    leadId,
    outcome: 'INITIATED',
    serverTs: { $gte: since },
  }).sort({ serverTs: -1 });
};

/**
 * Mark a touch ENGAGED and attach its follow-up LeadHistory.
 * Idempotent — calling twice is harmless.
 */
exports.markTouchEngaged = async (touchId, leadHistoryId) => {
  if (!touchId) return null;
  return LeadTouch.findByIdAndUpdate(
    touchId,
    {
      $set: { outcome: 'ENGAGED', followUpHistoryId: leadHistoryId },
    },
    { new: true }
  );
};

/**
 * Engagement-per-day report: how many distinct leads each employee genuinely
 * contacted on each day, with per-channel breakdown.
 *
 * Source of truth = LeadHistory rows where isEngagement = true (i.e. comment exists).
 * Touches (LeadTouch) are joined in to attribute a channel where available; rows
 * with no linked touch are bucketed under 'OTHER' (typical for web users who
 * called from a desk phone and then updated the lead).
 *
 * Visibility:
 *  - SUPER_ADMIN: all users in company
 *  - TEAM_ADMIN:  self + assigned team
 *  - USER:        self only
 */
exports.getEngagementPerDay = async (params, user) => {
  const { from, to, userId, teamLeaderId } = params;

  if (!user?.companyId) throw new Error('Invalid user');

  const companyOid = new Types.ObjectId(user.companyId);
  const start = from ? new Date(from) : new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const end = to ? new Date(to) : new Date();
  start.setUTCHours(0, 0, 0, 0);
  end.setUTCHours(23, 59, 59, 999);

  // Build the user-scope filter.
  const userFilter = {};
  if (user.role === userRoles.USER) {
    userFilter.commentedBy = user._id;
  } else if (user.role === userRoles.TEAM_ADMIN) {
    const teamIds = await User.distinct('_id', { assignedTL: user._id });
    userFilter.commentedBy = { $in: [user._id, ...teamIds] };
  } else if (userId) {
    userFilter.commentedBy = new Types.ObjectId(userId);
  } else if (teamLeaderId && user.role === userRoles.SUPER_ADMIN) {
    const teamIds = await User.distinct('_id', { assignedTL: teamLeaderId });
    userFilter.commentedBy = {
      $in: [new Types.ObjectId(teamLeaderId), ...teamIds],
    };
  }

  const LeadHistory = require('../lead/leadHistory.model');
  const callHistoryModel = require('../callHistory/callHistory.model');
  const LeadModel = require('../lead/lead.model');

  /** Strip non-digits and return last 10 digits for phone matching. */
  function last10(num) {
    if (!num) return '';
    const digits = String(num).replace(/\D/g, '');
    return digits.length >= 10 ? digits.slice(-10) : digits;
  }

  // Step 1: get engaged LeadHistory rows with their touches
  const rows = await LeadHistory.aggregate([
    {
      $match: {
        companyId: companyOid,
        isEngagement: true,
        date: { $gte: start, $lte: end },
        ...userFilter,
      },
    },
    {
      $lookup: {
        from: 'leadtouches',
        localField: 'touchId',
        foreignField: '_id',
        as: 'touch',
      },
    },
    {
      $project: {
        commentedBy: 1,
        leadId: 1,
        date: 1,
        day: {
          $dateToString: { format: '%Y-%m-%d', date: '$date', timezone: 'UTC' },
        },
        channel: {
          $ifNull: [{ $arrayElemAt: ['$touch.channel', 0] }, 'OTHER'],
        },
        touchServerTs: { $arrayElemAt: ['$touch.serverTs', 0] },
        source: 1,
        hasTouch: { $gt: [{ $size: '$touch' }, 0] },
      },
    },
  ]);

  // Step 2: collect unique userIds and leadIds from rows for call-log cross-check
  const userIdSet = new Set();
  const leadIdSet = new Set();
  rows.forEach(r => {
    userIdSet.add(r.commentedBy.toString());
    leadIdSet.add(r.leadId.toString());
  });

  // Step 3: fetch lead contactNumbers for matching
  const leads = await LeadModel.find({
    _id: { $in: Array.from(leadIdSet).map(id => new Types.ObjectId(id)) },
  }).select('_id contactNumber').lean();
  const leadPhoneMap = {}; // leadId -> last10 digits
  leads.forEach(l => { leadPhoneMap[l._id.toString()] = last10(l.contactNumber); });

  // Step 4: fetch call history for the date range + relevant users (single query)
  const callLogs = await callHistoryModel.find({
    companyId: companyOid,
    userId: { $in: Array.from(userIdSet).map(id => new Types.ObjectId(id)) },
    timestamp: { $gte: new Date(start.getTime() - 10 * 60000), $lte: new Date(end.getTime() + 10 * 60000) },
    duration: { $gt: 0 },
  }).select('userId phoneNumber timestamp duration').lean();

  // Index call logs by (userId, last10phone) for quick lookup
  const callIndex = {}; // `${userId}_${last10phone}` -> [timestamps]
  callLogs.forEach(c => {
    const key = `${c.userId.toString()}_${last10(c.phoneNumber)}`;
    if (!callIndex[key]) callIndex[key] = [];
    callIndex[key].push(c.timestamp.getTime());
  });

  // Step 5: classify each row
  // CALL tap + real call in log => verified
  // WhatsApp/Email/SMS tap + comment => tapOnly
  // Everything else => lowConfidence
  const classified = rows.map(r => {
    const leadPhone = leadPhoneMap[r.leadId.toString()] || '';
    let grade = 'lowConfidence';

    if (r.hasTouch && r.channel === 'CALL' && leadPhone) {
      // Check call log: call within touchTime-2min to commentTime+10min
      const touchTs = r.touchServerTs ? new Date(r.touchServerTs).getTime() : 0;
      const commentTs = r.date.getTime();
      const windowStart = touchTs ? touchTs - 2 * 60000 : commentTs - 32 * 60000;
      const windowEnd = commentTs + 10 * 60000;
      const key = `${r.commentedBy.toString()}_${leadPhone}`;
      const calls = callIndex[key] || [];
      if (calls.some(ts => ts >= windowStart && ts <= windowEnd)) {
        grade = 'verified';
      }
    } else if (r.hasTouch && ['WHATSAPP', 'EMAIL', 'SMS'].includes(r.channel)) {
      grade = 'tapOnly';
    }

    return { ...r, grade };
  });

  // Step 6: group by user+day (same as before but with new buckets)
  const grouped = {};
  classified.forEach(r => {
    const gKey = `${r.commentedBy.toString()}_${r.day}`;
    if (!grouped[gKey]) {
      grouped[gKey] = {
        userId: r.commentedBy,
        day: r.day,
        engaged: 0, verified: 0, tapOnly: 0, lowConfidence: 0,
        uniqueLeads: new Set(),
        byChannel: [],
      };
    }
    const g = grouped[gKey];
    g.engaged++;
    if (r.grade === 'verified') g.verified++;
    else if (r.grade === 'tapOnly') g.tapOnly++;
    else g.lowConfidence++;
    g.uniqueLeads.add(r.leadId.toString());
    g.byChannel.push(r.channel);
  });

  // Step 7: resolve user names
  const allUserIds = Array.from(userIdSet).map(id => new Types.ObjectId(id));
  const users = await User.find({ _id: { $in: allUserIds } }).select('_id name').lean();
  const userNameMap = {};
  users.forEach(u => { userNameMap[u._id.toString()] = u.name; });

  // Step 8: format output (backwards compatible: verified + lowConfidence still present)
  const result = Object.values(grouped)
    .map(g => {
      const counts = g.byChannel.reduce((acc, ch) => {
        acc[ch] = (acc[ch] || 0) + 1;
        return acc;
      }, {});
      return {
        userId: g.userId,
        userName: userNameMap[g.userId.toString()] || 'Unknown',
        day: g.day,
        engaged: g.engaged,
        verified: g.verified,
        tapOnly: g.tapOnly,
        lowConfidence: g.lowConfidence,
        uniqueLeads: g.uniqueLeads.size,
        byChannel: counts,
      };
    })
    .sort((a, b) => b.day.localeCompare(a.day) || b.engaged - a.engaged);

  return result;
};
