
const callHistoryModel = require('./callHistory.model')
const mongoose = require('mongoose');
const UserModel = require('../user/user.model');
const LeadModel=require('../lead/lead.model');
const LeadStatusModel=require('../leadStatus/leadStatus.model');
const userRoles = require('../../config/constants/userRoles')
const { callHistoryItemSchema } = require('./callHistory.validation');
const { last10 } = require('../../utility/phone');
const { uploadToS3, getPresignedUrl } = require('../../helpers/aws-s3.helper');
const moment = require('moment-timezone');

// Display timezone for call times. The mobile app's `dateTime` string was
// historically local time mislabeled as UTC; `timestamp` (epoch) has always
// been correct, so display strings are formatted from it.
const CALL_DISPLAY_TZ = 'Asia/Kolkata';
const formatCallDateTime = (call) =>
    call.timestamp
        ? moment(call.timestamp).tz(CALL_DISPLAY_TZ).format('YYYY-MM-DD hh:mm A')
        : call.dateTime;

// A call this short (seconds) is flagged as a possible fake "tick the box" call.
const SHORT_CALL_SECONDS = 10;
// This many calls to the same number within 24h flags possible call-count padding.
const REPEATED_CALL_THRESHOLD = 3;

/**
 * Check if `user` is allowed to view call data for `targetUserId`.
 * Super Admin: any user in company. Team Leader: self + team. Employee: self only.
 * Throws {code, message} on denial.
 */
async function assertCanViewUser(user, targetUserId) {
    if (!targetUserId || targetUserId.toString() === user._id.toString()) return; // own data
    if (user.role === userRoles.SUPER_ADMIN) return;
    if (user.role === userRoles.TEAM_ADMIN) {
        const teamIds = await UserModel.distinct('_id', { assignedTL: user._id });
        const allowed = new Set(teamIds.map(id => id.toString()));
        if (allowed.has(targetUserId.toString())) return;
    }
    throw { code: 403, message: 'You can only view your own call data.' };
}
exports.assertCanViewUser = assertCanViewUser;

/**
 * Map each normalized phone number in `nums` to the matching lead's _id for
 * this company. When several leads share a number, the most recently
 * updated lead wins. One query for the whole batch.
 */
async function findLeadIdsByNumbers(companyId, nums) {
    const leadByNum = new Map();
    if (!nums.length) return leadByNum;
    const leads = await LeadModel.find({
        companyId,
        $or: [
            { contactNumberNorm: { $in: nums } },
            { alternatePhoneNorm: { $in: nums } }
        ]
    })
        .sort({ updatedAt: 1 }) // ascending: later (more recent) overwrites earlier
        .select('_id contactNumberNorm alternatePhoneNorm')
        .lean();
    for (const lead of leads) {
        if (lead.contactNumberNorm) leadByNum.set(lead.contactNumberNorm, lead._id);
        if (lead.alternatePhoneNorm) leadByNum.set(lead.alternatePhoneNorm, lead._id);
    }
    return leadByNum;
}

/**
 * Count this user's already-stored calls per phone number in the 24h window
 * around the batch, for the repeatedCall flag. One query for the whole batch.
 */
async function countRecentCallsByNumber(user, calls) {
    const counts = new Map();
    const times = calls
        .map((c) => new Date(parseInt(c.timestamp)).getTime())
        .filter((t) => !isNaN(t));
    if (!times.length) return counts;
    const from = new Date(Math.min(...times) - 24 * 60 * 60 * 1000);
    const to = new Date(Math.max(...times));
    const rows = await callHistoryModel.aggregate([
        {
            $match: {
                companyId: user.companyId,
                userId: user._id,
                phoneNumber: { $in: [...new Set(calls.map((c) => c.phoneNumber).filter(Boolean))] },
                timestamp: { $gte: from, $lte: to }
            }
        },
        { $group: { _id: '$phoneNumber', count: { $sum: 1 } } }
    ]);
    for (const row of rows) counts.set(row._id, row.count);
    return counts;
}

exports.saveCallHistory = async (data, user) => {
    try {
        // Per-item validation: skip bad rows instead of rejecting the whole batch.
        const validCalls = [];
        let skippedCount = 0;
        for (const call of data) {
            const { error: valErr, value } = callHistoryItemSchema.validate(call, { convert: true });
            if (valErr) {
                skippedCount++;
                continue;
            }
            validCalls.push(value);
        }

        // Defense in depth: the app never sends PERSONAL/BLOCKED SIM calls, but
        // if any arrive, discard them instead of storing them.
        let discardedCount = 0;
        const storableCalls = validCalls.filter((call) => {
            if (call.simUsage === 'PERSONAL' || call.simUsage === 'BLOCKED') {
                discardedCount++;
                return false;
            }
            return true;
        });

        // Link calls to leads by normalized number — one query per batch.
        const nums = [...new Set(storableCalls.map((c) => last10(c.phoneNumber)).filter(Boolean))];
        const leadByNum = await findLeadIdsByNumbers(user.companyId, nums);

        // Existing call counts per number (24h window) for the repeatedCall flag.
        const recentCounts = await countRecentCallsByNumber(user, storableCalls);
        const batchCounts = new Map();
        for (const call of storableCalls) {
            if (call.phoneNumber) {
                batchCounts.set(call.phoneNumber, (batchCounts.get(call.phoneNumber) || 0) + 1);
            }
        }

        const callRecords = await Promise.all(
            storableCalls.map(async (call) => {
                const leadId = leadByNum.get(last10(call.phoneNumber)) || null;

                // BOTH (work+personal) SIM privacy rule: only calls matched to a
                // lead are stored; the rest never touch the database.
                if (call.simUsage === 'BOTH' && !leadId) {
                    discardedCount++;
                    return null;
                }

                // Check for existing call record
                const existingCall = await callHistoryModel.findOne({
                    companyId: user.companyId,
                    userId: user._id,
                    phoneNumber: call.phoneNumber,
                    timestamp: new Date(parseInt(call.timestamp)),
                    callType: call.type
                });

                if (existingCall) {
                    return null; // Skip existing calls
                }

                const duration = call?.duration || 0;
                const totalCallsToNumber =
                    (recentCounts.get(call.phoneNumber) || 0) + (batchCounts.get(call.phoneNumber) || 0);

                return {
                    companyId: user.companyId,
                    userId: user._id,
                    callerName: call?.name || 'Unknown Number',
                    phoneNumber: call?.phoneNumber,
                    timestamp: new Date(parseInt(call.timestamp)),
                    duration,
                    callType: call?.type,
                    rawType: call?.rawType,
                    dateTime: call?.dateTime,
                    leadId,
                    simSlot: call?.simSlot || undefined,
                    simSubscriptionId:
                        call?.simSubscriptionId != null && call?.simSubscriptionId !== ''
                            ? String(call.simSubscriptionId)
                            : undefined,
                    simUsage: call?.simUsage === 'BOTH' ? 'BOTH' : call?.simUsage === 'WORK' ? 'WORK' : undefined,
                    flags: {
                        shortCall: duration > 0 && duration < SHORT_CALL_SECONDS,
                        repeatedCall: totalCallsToNumber >= REPEATED_CALL_THRESHOLD
                    }
                };
            })
        );

        // Filter out nulls (existing/discarded records) and save new records
        const newRecords = callRecords.filter(record => record !== null);

        if (newRecords.length === 0) {
            console.log("No new calls to save")
            return { message: 'No new calls to save', savedCount: 0, skippedCount, discardedCount };
        }

        const savedCalls = await callHistoryModel.insertMany(newRecords, { ordered: false });
        console.log(`saveCallHistory: saved ${savedCalls.length}, skipped ${skippedCount}, discarded ${discardedCount}`)
        return {
            message: `Successfully saved ${savedCalls.length} call records`,
            savedCount: savedCalls.length,
            skippedCount,
            discardedCount,
            savedCalls
        };

    } catch (error) {
        console.error('Error in saveCallHistory:', error);
        console.log('Error in saveCallHistory:', error.message);
        return Promise.reject({
            success: false,
            message: error.message || 'Error saving call history',
            error: error
        });
    }
};

/**
 * Attach an uploaded recording (mobile app) to the caller's own call row.
 * Idempotent: re-sending for an already-uploaded call is a no-op, so the
 * app's retry queue can't duplicate files on S3.
 */
exports.attachRecording = async ({ callHistoryId, durationSec }, file, user) => {
    try {
        if (!file || !file.buffer) {
            throw { code: 400, message: 'Recording file is required.' };
        }
        const call = await callHistoryModel.findOne({
            _id: callHistoryId,
            companyId: user.companyId,
            userId: user._id // only the call's own user can attach its recording
        });
        if (!call) {
            throw { code: 404, message: 'Call record not found.' };
        }
        if (call.recording?.status === 'uploaded' && call.recording?.s3Key) {
            return { recordingStatus: 'uploaded', alreadyUploaded: true };
        }

        const { url, key } = await uploadToS3(file, `call-recordings/${user.companyId}`);
        call.recording = {
            s3Key: key,
            s3Url: url,
            durationSec: Number(durationSec) || call.duration || 0,
            sizeBytes: file.size,
            status: 'uploaded'
        };
        await call.save();
        return { recordingStatus: 'uploaded' };
    } catch (error) {
        return Promise.reject(error);
    }
};

/**
 * Short-lived playback URL for a call recording.
 * Managers only: Super Admin (company-wide) and Team Leader (own team).
 */
exports.getRecordingUrl = async (callId, user) => {
    try {
        if (user.role !== userRoles.SUPER_ADMIN && user.role !== userRoles.TEAM_ADMIN) {
            throw { code: 403, message: 'Recordings can be viewed by managers only.' };
        }
        const call = await callHistoryModel.findOne({
            _id: callId,
            companyId: user.companyId
        }).lean();
        if (!call) {
            throw { code: 404, message: 'Call record not found.' };
        }
        await assertCanViewUser(user, call.userId);
        if (!call.recording?.s3Key) {
            throw { code: 404, message: 'No recording available for this call.' };
        }
        const expiresInSec = 300;
        return { url: getPresignedUrl(call.recording.s3Key, expiresInSec), expiresInSec };
    } catch (error) {
        return Promise.reject(error);
    }
};

// Helper function to parse duration into HH:MM:SS format
const formatDuration = (seconds) => {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const remainingSeconds = seconds % 60;
    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(remainingSeconds).padStart(2, '0')}`;
};


exports.callReport = async (data, user) => {
    try {
        const { userId, startDate, endDate } = data;
        // Role check: employees can only see their own data
        if (userId) await assertCanViewUser(user, userId);
        /////// first call report get function
        if (userId) {
            let getcallreport1 = await getcallreport(userId, startDate, endDate, user);

            let getcallreportlist1 = await getcallreportlist(startDate, endDate, user);
            return { ...getcallreport1, ...getcallreportlist1 }
        }
        return await getcallreportlist(startDate, endDate, user);
    } catch (error) {
        return Promise.reject({
            success: false,
            message: error.message || 'Error saving call history',
            error: error
        });
    }
};
  
async function getcallreport(userId, startDate, endDate, user) {
    // Convert start date to beginning of day (00:00:00)
    const start = new Date(startDate);
    start.setUTCHours(0, 0, 0, 0);
    // Convert end date to end of day (23:59:59.999)
    const end = new Date(endDate);
    end.setUTCHours(23, 59, 59, 999);
    // Base query
    const query = {
        userId: new mongoose.Types.ObjectId(userId),
        companyId: user.companyId
    };
    // Add date range if provided
    if (startDate && endDate) {
        query.timestamp = {
            $gte: start,
            $lte: end
        };
    }
    // Get all calls for the period
    const calls = await callHistoryModel.find(query);
    // Calculate summary statistics
    const summary = {
        incoming: calls.filter(call => call.callType === 'INCOMING'),
        outgoing: calls.filter(call => call.callType === 'OUTGOING'),
        missed: calls.filter(call => call.callType === 'MISSED'),
        rejected: calls.filter(call => call.callType === 'REJECTED'),
        unknown: calls.filter(call => call.callType === 'UNKNOWN')
    };
    // Calculate total duration
    const totalDuration = calls.reduce((acc, call) => acc + (call.duration || 0), 0);
    // Find top caller
    const callerCount = {};
    calls.forEach(call => {
        callerCount[call.phoneNumber] = (callerCount[call.phoneNumber] || 0) + 1;
    });
    const topCaller = Object.entries(callerCount)
        .sort(([, a], [, b]) => b - a)[0] || [];
    // Find longest call
    const longestCall = calls.reduce((max, call) =>
        (call.duration > (max?.duration || 0)) ? call : max, null);
    // Calculate average durations
    const connectedCalls = calls.filter(call => call.duration > 0);
    const avgDurationPerCall = connectedCalls.length > 0
        ? connectedCalls.reduce((acc, call) => acc + call.duration, 0) / connectedCalls.length
        : 0;
    //////this is graph api data for mobile 
    const graphdata = [
        { key: 1, value: summary.incoming.length, svg: { fill: '#3498db' }, title: 'Incoming Call' },
        { key: 2, value: summary.outgoing.length, svg: { fill: '#2ecc71' }, title: 'Outgoing Call' },
        { key: 3, value: summary.missed.length, svg: { fill: '#f39c12' }, title: 'Missed Call' },
        { key: 4, value: summary.rejected.length, svg: { fill: '#e74c3c' }, title: 'Rejected Call' },
        { key: 5, value: summary.unknown.length, svg: { fill: '#e74acb' }, title: 'Unknown Call' },
    ];
    return response = {
        summary: {
            callType: [
                {
                    calltype: 'incoming',
                    calls: summary.incoming.length,
                    duration: formatDuration(summary.incoming.reduce((acc, call) => acc + (call.duration || 0), 0))
                },
                {
                    calltype: 'outgoing',
                    calls: summary.outgoing.length,
                    duration: formatDuration(summary.outgoing.reduce((acc, call) => acc + (call.duration || 0), 0))
                },
                {
                    calltype: 'missed',
                    calls: summary.missed.length,
                    duration: formatDuration(summary.missed.reduce((acc, call) => acc + (call.duration || 0), 0))
                },
                {
                    calltype: 'rejected',
                    calls: summary.rejected.length,
                    duration: formatDuration(summary.rejected.reduce((acc, call) => acc + (call.duration || 0), 0))
                },
                {
                    calltype: 'unknown',
                    calls: summary.unknown.length,
                    duration: formatDuration(summary.unknown.reduce((acc, call) => acc + (call.duration || 0), 0))
                },
                {
                    calltype: 'total',
                    calls: calls.length,
                    duration: formatDuration(totalDuration)
                }
            ],
            stats: {
                missCall: summary.missed.length,
                notConnectedCall: summary.missed.length + summary.rejected.length,
                connectedCalls: connectedCalls.length,
                rejected: summary.rejected.length,
                workingHours: formatDuration(totalDuration)
            }
        },
        graphdata,
        analysis: {
            mobileCallAnalysis: {
                topCaller: {
                    number: topCaller[0] || '',
                    totalCalls: topCaller[1] || 0
                }
            },
            totalCallDurationAnalysis: {
                longestDuration: longestCall ? {
                    duration: formatDuration(longestCall.duration),
                    callTo: longestCall.phoneNumber,
                    callTime: formatCallDateTime(longestCall)
                } : null
            },
            averageCallDurationAnalysis: {
                perCall: formatDuration(Math.floor(avgDurationPerCall)),
                totalCalls: calls.length,
                perDay: formatDuration(Math.floor(totalDuration / (calls.length || 1))),
                totalDays: calls.length ? 1 : 0 // This should be calculated based on date range
            }
        }
    };
}

async function getcallreportlist(startDate, endDate, user) {
    // Convert dates
    const start = new Date(startDate);
    start.setUTCHours(0, 0, 0, 0);

    const end = new Date(endDate);
    end.setUTCHours(23, 59, 59, 999);

    // Base query for company
    let userQuery = {
        companyId: user.companyId
    };
   
    // If user is not admin, apply role-based filters
if (user.role !== userRoles.SUPER_ADMIN) {
    if (user.role === userRoles.TEAM_ADMIN) {
        // For Team Leader - show their own data AND their team members
        userQuery.$or = [
            { _id: user._id },              // Team Leader themselves
            { assignedTL: user._id }        // Their team members
        ];
    } else {
        // For regular users - only show their own data
        userQuery._id = user._id;
    }
}




    // Get all relevant users
    const users = await UserModel.find(userQuery).select('_id name role email phone');

    // Get call statistics for each user
    const employeeList = await Promise.all(users.map(async (employee, index) => {
        const callQuery = {
            userId: employee._id,
            companyId: user.companyId,
            timestamp: {
                $gte: start,
                $lte: end
            }
        };

        const calls = await callHistoryModel.find(callQuery);

        // Calculate statistics
        const totalCalls = calls.length;
        const totalDuration = calls.reduce((acc, call) => acc + (call.duration || 0), 0);
        const connectedCalls = calls.filter(call => call.duration > 0);
        const avgDuration = connectedCalls.length > 0
            ? connectedCalls.reduce((acc, call) => acc + call.duration, 0) / connectedCalls.length
            : 0;

        return {
            employeeId: 'COM0' + index + 1,
            userId: employee._id,
            user: employee.name,
            email: employee.email,
            phone: employee.phone,
            role: employee.role,
            highestCalls: totalCalls,
            totalDuration: formatDuration(totalDuration),
            averageCallDuration: formatDuration(Math.floor(avgDuration)),
            callDetails: {
                incoming: calls.filter(call => call.callType === 'INCOMING').length,
                outgoing: calls.filter(call => call.callType === 'OUTGOING').length,
                missed: calls.filter(call => call.callType === 'MISSED').length,
                rejected: calls.filter(call => call.callType === 'REJECTED').length,
                unknown: calls.filter(call => call.callType === 'UNKNOWN').length
            }
        };
    }));

    // Sort by highest calls
    employeeList.sort((a, b) => b.highestCalls - a.highestCalls);

    return {
        employeeList
    };
}



//////////////  get call list 
exports.getCallList = async ({ startDate, endDate, userId }, { page = 1, limit = 10, search }, user) => {
    try {
      // Role check: employees can only see their own data
      await assertCanViewUser(user, userId);
      // For employees without explicit userId, default to self
      const effectiveUserId = userId || (user.role === userRoles.USER ? user._id : null);

      // Build base query
      const query = {
        companyId: user.companyId
      };

      // Add userId filter if provided or if user is not admin
      if (effectiveUserId) {
        query.userId = effectiveUserId;
      }
   

       // Convert start date to beginning of day (00:00:00)
    const start = new Date(startDate);
    start.setUTCHours(0, 0, 0, 0);
    // Convert end date to end of day (23:59:59.999)
    const end = new Date(endDate);
    end.setUTCHours(23, 59, 59, 999);
    // Base query
 
    // Add date range if provided
    if (startDate && endDate) {
        query.timestamp = {
            $gte: start,
            $lte: end
        };
    }
  
     
  
      // Add search filter
      if (search) {
        query.$or = [
          { callerName: new RegExp(search, 'i') },
          { phoneNumber: new RegExp(search, 'i') }
        ];
      }
  
      // Calculate pagination
      const skip = (parseInt(page) - 1) * parseInt(limit);
  
      // Fetch data and count in parallel
      const [calls, total] = await Promise.all([
        callHistoryModel.find(query)
          .sort({ timestamp: -1 })
          .skip(skip)
          .limit(parseInt(limit))
          .lean(),
          callHistoryModel.countDocuments(query)
      ]);
  
      // Format call data
      const formattedCalls = calls.map((call, index) => ({
        clientName: call.callerName || call.phoneNumber,
        mobileNo: call.phoneNumber,
        callDateTime: formatCallDateTime(call),
        duration: formatDuration1(call.duration),
        callType: call.callType,
        rawType: call.rawType
      }));
  
      return {
        calls: formattedCalls,
        pagination: {
          total,
          page: parseInt(page),
          limit: parseInt(limit),
          pages: Math.ceil(total / limit)
        }
      };
  
    } catch (error) {
      return Promise.reject(error);
    }
  };
  
  // Helper function
  const formatDuration1 = (seconds) => {
    if (!seconds) return '0h 0m 0s';
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const remainingSeconds = seconds % 60;
    return `${hours}h ${minutes}m ${remainingSeconds}s`;
  };

/**
 * Calls linked to a lead, for the lead-detail "Calls" section.
 * Role scope: Admin = all, TL = own team, Employee = own calls only.
 */
exports.getLeadCalls = async (leadId, user) => {
    try {
        const lead = await LeadModel.findOne({ _id: leadId, companyId: user.companyId })
            .select('_id')
            .lean();
        if (!lead) {
            throw { code: 404, message: 'Lead not found.' };
        }

        const query = { companyId: user.companyId, leadId: lead._id };
        if (user.role === userRoles.TEAM_ADMIN) {
            const teamIds = await UserModel.distinct('_id', { assignedTL: user._id });
            query.userId = { $in: [user._id, ...teamIds] };
        } else if (user.role !== userRoles.SUPER_ADMIN) {
            query.userId = user._id;
        }

        const calls = await callHistoryModel.find(query)
            .sort({ timestamp: -1 })
            .limit(100)
            .populate({ path: 'userId', select: 'name' })
            .lean();

        return {
            calls: calls.map((call) => ({
                _id: call._id,
                user: call.userId?.name || '',
                callType: call.callType,
                callDateTime: formatCallDateTime(call),
                duration: formatDuration1(call.duration),
                simSlot: call.simSlot || '',
                hasRecording: call.recording?.status === 'uploaded',
                flags: call.flags || {}
            }))
        };
    } catch (error) {
        return Promise.reject(error);
    }
};

// A missed call counts as attended when the user calls the number back
// within this many hours.
const MISSED_CALLBACK_WINDOW_HOURS = 24;

/**
 * Missed / never-attended report: incoming MISSED/REJECTED calls with no
 * outgoing callback from the same user within the callback window.
 * Role-scoped like the other call reports.
 */
exports.missedCallReport = async ({ startDate, endDate }, user) => {
    try {
        const end = endDate ? new Date(endDate) : new Date();
        end.setUTCHours(23, 59, 59, 999);
        const start = startDate ? new Date(startDate) : new Date(end.getTime() - 7 * 24 * 60 * 60 * 1000);
        start.setUTCHours(0, 0, 0, 0);

        // Role-scoped users (same shape as getcallreportlist).
        const userQuery = { companyId: user.companyId };
        if (user.role !== userRoles.SUPER_ADMIN) {
            if (user.role === userRoles.TEAM_ADMIN) {
                userQuery.$or = [{ _id: user._id }, { assignedTL: user._id }];
            } else {
                userQuery._id = user._id;
            }
        }
        const users = await UserModel.find(userQuery).select('_id name').lean();
        const userIds = users.map((u) => u._id);
        const nameByUser = new Map(users.map((u) => [u._id.toString(), u.name]));

        const missedCalls = await callHistoryModel.find({
            companyId: user.companyId,
            userId: { $in: userIds },
            callType: { $in: ['MISSED', 'REJECTED'] },
            timestamp: { $gte: start, $lte: end }
        })
            .sort({ timestamp: -1 })
            .populate({ path: 'leadId', select: 'firstName lastName' })
            .lean();

        if (missedCalls.length === 0) {
            return { summary: { missed: 0, rejected: 0, attended: 0, neverAttended: 0 }, calls: [] };
        }

        // One query: later outgoing calls by these users to the missed numbers.
        const windowMs = MISSED_CALLBACK_WINDOW_HOURS * 60 * 60 * 1000;
        const outgoing = await callHistoryModel.find({
            companyId: user.companyId,
            userId: { $in: userIds },
            callType: 'OUTGOING',
            phoneNumber: { $in: [...new Set(missedCalls.map((c) => c.phoneNumber).filter(Boolean))] },
            timestamp: { $gte: start, $lte: new Date(end.getTime() + windowMs) }
        })
            .select('userId phoneNumber timestamp')
            .lean();

        const wasCalledBack = (missed) =>
            outgoing.some(
                (out) =>
                    out.userId.toString() === missed.userId.toString() &&
                    out.phoneNumber === missed.phoneNumber &&
                    out.timestamp > missed.timestamp &&
                    out.timestamp.getTime() - missed.timestamp.getTime() <= windowMs
            );

        let attended = 0;
        const neverAttended = [];
        for (const missed of missedCalls) {
            if (wasCalledBack(missed)) {
                attended++;
                continue;
            }
            const leadName = missed.leadId
                ? `${missed.leadId.firstName || ''} ${missed.leadId.lastName || ''}`.trim()
                : '';
            neverAttended.push({
                _id: missed._id,
                user: nameByUser.get(missed.userId.toString()) || '',
                phoneNumber: missed.phoneNumber,
                callerName: missed.callerName || '',
                callType: missed.callType,
                missedAt: formatCallDateTime(missed),
                leadId: missed.leadId?._id || null,
                leadName
            });
        }

        return {
            summary: {
                // Separate tiles: a REJECTED call (employee cut it) is a
                // stronger signal than a MISSED one (didn't pick up).
                missed: missedCalls.filter((c) => c.callType === 'MISSED').length,
                rejected: missedCalls.filter((c) => c.callType === 'REJECTED').length,
                attended,
                neverAttended: neverAttended.length
            },
            calls: neverAttended
        };
    } catch (error) {
        return Promise.reject(error);
    }
};

///////////  sela report
exports.productSaleReport = async (data, user) => {
    const { assignedAgent, leadSource, ProductService, leadStatus, startDate, endDate } = data;
    
    try {
        // Convert start date to beginning of day (00:00:00)
        const start = new Date(startDate);
        start.setUTCHours(0, 0, 0, 0);

        // Convert end date to end of day (23:59:59.999)
        const end = new Date(endDate);
        end.setUTCHours(23, 59, 59, 999);

        // Build base match criteria for aggregation
        const matchCriteria = {
            followUpDate: {
                $gte: start,
                $lte: end
            },
            companyId: user.companyId,
        };

        // Add additional filters if provided  
        if (leadSource) matchCriteria.leadSource = new mongoose.Types.ObjectId(leadSource);
        if (ProductService) matchCriteria.productService = new mongoose.Types.ObjectId(ProductService);
        if (assignedAgent) matchCriteria.assignedAgent = new mongoose.Types.ObjectId(assignedAgent);
        if (leadStatus) matchCriteria.leadStatus = new mongoose.Types.ObjectId(leadStatus);

        // First get all won status IDs
        const wonStatusIds = await LeadStatusModel.find({ companyId: user.companyId, wonStatus: true }).distinct('_id');
        
        // Aggregate pipeline for sales report
        const reportData = await LeadModel.aggregate([
            {
                $match: matchCriteria
            },
            // for user information
            {
                $lookup: {
                    from: 'users',
                    localField: 'assignedAgent',
                    foreignField: '_id',
                    as: 'userInfo'
                }
            },
            {
                $unwind: '$userInfo'
            },
            // for Status information
            {
                $lookup: {
                    from: 'leadstatuses',
                    localField: 'leadStatus',
                    foreignField: '_id',
                    as: 'statusInfo'
                }
            },
            {
                $unwind: '$statusInfo'
            },
            // Group by assignedAgent
            {
                $group: {
                    _id: '$assignedAgent',
                    clientName: { $first: '$userInfo.name' },
                    totalLeads: { $sum: 1 },
                    wonLeads: {
                        $sum: {
                            $cond: [
                                { $in: ['$leadStatus', wonStatusIds] },
                                1,
                                0
                            ]
                        }
                    },
                    totalAmount: {
                        $sum: {
                            $cond: [
                                { 
                                    $and: [
                                        { $in: ['$leadStatus', wonStatusIds] },
                                        { $ifNull: ['$leadWonAmount', false] }
                                    ]
                                },
                                { $ifNull: ['$leadWonAmount', 0] },
                                0
                            ]
                        }
                    }
                }
            },
            {
                $project: {
                    _id: 0,
                    clientName: 1,
                    totalLeads: 1,
                    wonLeads: 1,
                    ratio: {
                        $multiply: [
                            {
                                $cond: [
                                    { $eq: ['$totalLeads', 0] },
                                    0,
                                    { $divide: ['$wonLeads', '$totalLeads'] }
                                ]
                            },
                            100
                        ]
                    },
                    totalAmount: { $ifNull: ['$totalAmount', 0] }
                }
            }
        ]);

        // Calculate summary statistics
        const summary = reportData.reduce((acc, curr) => {
            acc.total += curr.totalLeads;
            acc.won += curr.wonLeads;
            acc.amount += (curr.totalAmount || 0); // Handle null/undefined amounts
            return acc;
        }, { total: 0, won: 0, amount: 0 });

        summary.ratio = summary.total ? ((summary.won / summary.total) * 100).toFixed(2) : '0.00';

        // Format data for response
        const formattedData = reportData.map((item, index) => ({
            srNo: index + 1,
            clientName: item.clientName,
            leadPrice: item.totalAmount || 0 // Handle null/undefined amounts
        }));

        return {
            summary,
            leads: formattedData
        };

    } catch (error) {
        console.error('Product Sale Report Error:', error);
        throw new Error('Failed to generate product sale report');
    }
};




