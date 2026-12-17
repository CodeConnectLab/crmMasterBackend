/**
 * Daily call report email to each company's Super Admins.
 *
 * Runs at 08:00 IST and covers the previous IST day: per-employee calls,
 * connected calls, talk time, missed calls and lead-linked calls.
 * Opt-out per company via settings.dailyCallEmail = false.
 */
const cron = require('node-cron');
const moment = require('moment-timezone');
const CallHistory = require('./callHistory.model');
const Company = require('../company/company.model');
const User = require('../user/user.model');
const { sendMail } = require('../../mailer');
const userRoles = require('../../config/constants/userRoles');

const REPORT_TZ = 'Asia/Kolkata';

const formatTalkTime = (seconds) => {
  const total = Number(seconds) || 0;
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  return hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
};

/** Per-employee call stats for one company in [start, end]. */
async function buildCompanyRows(companyId, start, end) {
  const rows = await CallHistory.aggregate([
    { $match: { companyId, timestamp: { $gte: start, $lte: end } } },
    {
      $group: {
        _id: '$userId',
        calls: { $sum: 1 },
        connected: { $sum: { $cond: [{ $gt: ['$duration', 0] }, 1, 0] } },
        talkTimeSec: { $sum: { $ifNull: ['$duration', 0] } },
        missed: {
          $sum: { $cond: [{ $in: ['$callType', ['MISSED', 'REJECTED']] }, 1, 0] }
        },
        leadCalls: {
          $sum: { $cond: [{ $ne: [{ $ifNull: ['$leadId', null] }, null] }, 1, 0] }
        }
      }
    },
    { $lookup: { from: 'users', localField: '_id', foreignField: '_id', as: 'user' } },
    { $unwind: '$user' },
    {
      $project: {
        _id: 0,
        name: '$user.name',
        calls: 1,
        connected: 1,
        talkTimeSec: 1,
        missed: 1,
        leadCalls: 1
      }
    },
    { $sort: { calls: -1 } }
  ]);
  return rows.map((row) => ({ ...row, talkTime: formatTalkTime(row.talkTimeSec) }));
}

const sendDailyCallReports = async () => {
  try {
    const dayStart = moment.tz(REPORT_TZ).subtract(1, 'day').startOf('day');
    const dayEnd = moment.tz(REPORT_TZ).subtract(1, 'day').endOf('day');
    const dateLabel = dayStart.format('DD MMM YYYY');

    const companies = await Company.find({})
      .select('_id name settings.dailyCallEmail')
      .lean();

    for (const company of companies) {
      try {
        if (company.settings?.dailyCallEmail === false) continue;
        const rows = await buildCompanyRows(company._id, dayStart.toDate(), dayEnd.toDate());
        if (rows.length === 0) continue; // no call data — nothing to report

        const admins = await User.find({
          companyId: company._id,
          role: userRoles.SUPER_ADMIN
        })
          .select('email')
          .lean();
        const toEmail = admins.map((admin) => admin.email).filter(Boolean).join(',');
        if (!toEmail) continue;

        const totals = rows.reduce(
          (acc, row) => ({
            calls: acc.calls + row.calls,
            connected: acc.connected + row.connected,
            talkTimeSec: acc.talkTimeSec + row.talkTimeSec,
            missed: acc.missed + row.missed,
            leadCalls: acc.leadCalls + row.leadCalls
          }),
          { calls: 0, connected: 0, talkTimeSec: 0, missed: 0, leadCalls: 0 }
        );

        await sendMail({
          templateName: 'daily-call-report',
          toEmail,
          subject: `Daily call report — ${dateLabel} — ${company.name}`,
          locals: {
            companyName: company.name,
            dateLabel,
            rows,
            totals: { ...totals, talkTime: formatTalkTime(totals.talkTimeSec) }
          }
        });
        console.log(`Daily call report sent for company ${company._id} (${rows.length} employees).`);
      } catch (error) {
        // One company's failure (e.g. SMTP) must not block the rest.
        console.error(`Daily call report failed for company ${company._id}:`, error);
      }
    }
  } catch (error) {
    console.error('Error sending daily call reports:', error);
  }
};

const initDailyCallReportCron = () => {
  cron.schedule('0 8 * * *', sendDailyCallReports, { timezone: REPORT_TZ });
  console.log('Daily call report cron scheduled (08:00 IST).');
};

module.exports = { initDailyCallReportCron, sendDailyCallReports, buildCompanyRows };
