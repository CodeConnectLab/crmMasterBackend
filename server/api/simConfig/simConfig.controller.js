'use strict';

const service = require('./simConfig.service');

exports.upsertSimConfig = (req, res, next) => {
  return service.upsertSimConfig(req.body, req.user)
    .then(result => responseHandler.success(res, result, 'SIM configuration saved successfully!', 200))
    .catch(error => responseHandler.error(res, error, error.message, error.code || 500));
};

exports.getSimConfig = (req, res, next) => {
  return service.getSimConfig(req.query, req.user)
    .then(result => responseHandler.success(res, result, 'SIM configuration retrieved successfully!', 200))
    .catch(error => responseHandler.error(res, error, error.message, error.code || 500));
};
