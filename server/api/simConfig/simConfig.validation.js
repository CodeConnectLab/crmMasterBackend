'use strict';

const Joi = require('joi');

const simItemSchema = Joi.object({
  subscriptionId: Joi.alternatives()
    .try(Joi.string().min(1), Joi.number())
    .required()
    .messages({ 'any.required': 'subscriptionId is required' }),
  slotIndex: Joi.number().optional(),
  carrierName: Joi.string().allow('', null).optional(),
  label: Joi.string().allow('', null).optional(),
  usage: Joi.string()
    .valid('WORK', 'BOTH', 'PERSONAL', 'BLOCKED')
    .required()
    .messages({
      'any.only': 'usage must be one of: WORK, BOTH, PERSONAL, BLOCKED',
      'any.required': 'usage is required'
    })
}).unknown(true);

exports.validateUpsertSimConfig = {
  body: Joi.object({
    sims: Joi.array().items(simItemSchema).required().messages({
      'array.base': 'sims must be an array',
      'any.required': 'sims is required'
    })
  })
};
