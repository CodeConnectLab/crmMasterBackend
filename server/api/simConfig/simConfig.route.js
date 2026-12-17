'use strict';

const express = require('express'),
  { joiValidate } = require("../../helpers/apiValidation.helper"),
  controller = require('./simConfig.controller'),
  auth = require('../auth/auth.service'),
  validationInputs = require('./simConfig.validation'),
  router = express.Router(),
  usersVersion = '/v1',
  options = {
    wantResponse: true,
  };

// Mobile app saves the user's own SIM configuration.
router.put(usersVersion + "/sim-config",
  auth.isAuthenticated({}),
  joiValidate(validationInputs.validateUpsertSimConfig, options),
  controller.upsertSimConfig);

// Own config by default; ?userId= allowed for Admin / TL (own team).
router.get(usersVersion + "/sim-config",
  auth.isAuthenticated({}),
  controller.getSimConfig);

module.exports = router;
