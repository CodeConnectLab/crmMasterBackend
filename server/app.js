'use strict';
const express = require('express');
let app = express();
let server = require('http').createServer(app);
var mongoose = require('mongoose');

require('dotenv').config({
	path: __dirname + '/config/.env'
});

// Crash/error reporting — off unless SENTRY_DSN is set in config/.env.
const Sentry = require('@sentry/node');
if (process.env.SENTRY_DSN) {
    Sentry.init({
        dsn: process.env.SENTRY_DSN,
        tracesSampleRate: 0, // errors only, no performance tracing
    });
}
/////////// this for notification
const { initializeNotificationScheduler, refreshSchedules } = require('./api/notificationSetting/sendPushNotification');
// Initialize when app starts
 initializeNotificationScheduler();

/////////// purge old call history (>60 days) daily
const { initCallHistoryPurgeCron } = require('./api/callHistory/purgeOldCallHistory');
initCallHistoryPurgeCron();

/////////// daily call report email to company owners (08:00 IST)
const { initDailyCallReportCron } = require('./api/callHistory/dailyCallReport');
initDailyCallReportCron();
process.env.NODE_ENV = process.env.NODE_ENV ? process.env.NODE_ENV : 'development';

const config = require('./config/environment');

//make database conection
require('./config/dataSource')(config);

global.responseHandler = require('./config/responseHandler');

require('./config/express')(app);
require('./routes')(app);

// Must come after the routes so route errors reach Sentry.
if (process.env.SENTRY_DSN) {
    Sentry.setupExpressErrorHandler(app);
}

server.listen(config.port, config.ip, function () {
    console.log(" server is running on port", config.port);
});

// Expose app
exports = module.exports = app;