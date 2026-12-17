'use strict';

const express = require('express'),
  { joiValidate } = require("../../helpers/apiValidation.helper"),
  controller = require('./callHistory.controller'),
  auth = require('../auth/auth.service'),
  // activity = require('../activity/activity.json'),
  validationInputs = require('./callHistory.validation'),
  router = express.Router(),
  usersVersion = '/v1',
  options = {
    wantResponse: true,
  };
const { handleAudioUpload } = require('../../config/fileUpload');



/////  Add Call history of users
router.post(usersVersion + "/call-history",
    auth.isAuthenticated({
  }),
  joiValidate(validationInputs.validateCallHistory, options),
  controller.saveCallHistory);




/////  Attach a call recording (mobile app, multipart field 'file')
router.post(usersVersion + "/call-history/recording",
  auth.isAuthenticated({}),
  handleAudioUpload,
  joiValidate(validationInputs.validateAttachRecording, options),
  controller.attachRecording);

/////  Short-lived playback URL (Super Admin / Team Leader own team only)
router.get(usersVersion + "/call-history/:id/recording-url",
  auth.isAuthenticated({}),
  controller.getRecordingUrl);

/////  Calls linked to a lead (lead-detail "Calls" section, role-scoped)
router.get(usersVersion + "/lead/:id/calls",
  auth.isAuthenticated({}),
  controller.getLeadCalls);

/////  Missed / never-attended report (role-scoped; ?startDate=&endDate=)
router.get(usersVersion + "/reports/missed-calls",
  auth.isAuthenticated({}),
  controller.missedCallReport);


///////// Call report
router.post(usersVersion+ "/call-report",
   auth.isAuthenticated({
   }),
   //joiValidate(validationInputs.validateCallReport, options),
   controller.callReport)

///////// product sale report
router.post(usersVersion+ "/product-sale-report",
  auth.isAuthenticated({

  }),
  joiValidate(validationInputs.validateProductSaleReport, options),
  controller.productSaleReport)

  /////////   get call detail by date and user
  router.post(usersVersion+ "/getCallList",
    auth.isAuthenticated({
  
    }),
    joiValidate(validationInputs.validateGetCallList, options),
    controller.getCallList)














  module.exports = router;