// const Joi = require('joi'),
//   { USER_ROLES } = require("../../config/constants");
// Joi.objectId = require('joi-objectid')(Joi);
// 

// const callHistorySchema = Joi.object({
//   dateTime: Joi.string()
//     .required()
//     .messages({
//       'string.base': 'dateTime must be a string',
//       'string.empty': 'dateTime cannot be empty',
//       'any.required': 'DateTime is required'
//     }),

//   duration: Joi.number()
//     .required()
//     .min(0)
//     .messages({
//       'number.base': 'Duration must be a number',
//       'number.min': 'Duration cannot be negative',
//       'any.required': 'Duration is required'
//     }),

//   name: Joi.string()
//     .optional()
//     .allow('')
//     .messages({
//       'string.base': 'name must be a string',
//       'string.empty': 'Name cannot be empty',
//       'any.required': 'Name is required'
//     }),

//   phoneNumber: Joi.string()
//     .required()
//     .messages({
//       'string.base': 'phoneNumber must be a string',
//       'string.empty': 'Phone number cannot be empty',
//       'any.required': 'Phone number is required'
//     }),

//   rawType: Joi.number()
//     .required()
//     .messages({
//       'number.base': 'rawType must be a number',
//       'any.required': 'Raw type is required'
//     }),

//   timestamp: Joi.string()
//     .required()
//     .messages({
//       'string.base': 'timestamp must be a string',
//       'string.empty': 'Timestamp cannot be empty',
//       'any.required': 'Timestamp is required'
//     }),

//   type: Joi.string()
//     .required()
//     .messages({
//       'string.base': 'type must be a string',
//       'string.empty': 'Type cannot be empty',
//       'any.required': 'Type is required'
//     })
// });

// exports.validateCallHistory = {
//   body: Joi.array().items(callHistorySchema).messages({
//     'array.base': 'Input must be an array'
//   })
// };


const Joi = require('joi');

// Schema aligned with what the mobile app actually sends.
// Extra keys (simSlot, etc.) are allowed so old + new APKs both pass.
const VALID_CALL_TYPES = ['INCOMING', 'OUTGOING', 'MISSED', 'REJECTED', 'UNKNOWN'];

const callHistoryItemSchema = Joi.object({
  type: Joi.string()
    .valid(...VALID_CALL_TYPES)
    .required()
    .messages({
      'any.only': 'type must be one of: ' + VALID_CALL_TYPES.join(', '),
      'any.required': 'Type is required'
    }),

  rawType: Joi.number()
    .optional()
    .messages({
      'number.base': 'rawType must be a number'
    }),

  name: Joi.string()
    .allow('', null)
    .optional()
    .messages({
      'string.base': 'name must be a string'
    }),

  duration: Joi.number()
    .min(0)
    .default(0)
    .messages({
      'number.base': 'Duration must be a number',
      'number.min': 'Duration cannot be negative'
    }),

  dateTime: Joi.string()
    .required()
    .messages({
      'string.base': 'dateTime must be a string',
      'string.empty': 'dateTime cannot be empty',
      'any.required': 'DateTime is required'
    }),

  // Mobile sends epoch-ms as a string, but accept number too.
  timestamp: Joi.alternatives()
    .try(Joi.string().min(1), Joi.number())
    .required()
    .messages({
      'any.required': 'Timestamp is required'
    }),

  phoneNumber: Joi.string()
    .allow('')
    .required()
    .messages({
      'string.base': 'phoneNumber must be a string',
      'any.required': 'Phone number is required'
    }),

  // Phase 1 SIM fields — optional: old APKs don't send them.
  simSlot: Joi.string().allow('', null).optional(),

  simSubscriptionId: Joi.alternatives()
    .try(Joi.string().allow('', null), Joi.number())
    .optional(),

  // PERSONAL/BLOCKED should never reach the server (the app filters them), but
  // accept them in the schema so such items are discarded, not marked invalid.
  simUsage: Joi.string()
    .valid('WORK', 'BOTH', 'PERSONAL', 'BLOCKED')
    .optional()
}).unknown(true); // allow extra keys without breaking

exports.callHistoryItemSchema = callHistoryItemSchema;

exports.validateCallHistory = {
  body: Joi.array().items(Joi.any()).required().min(1).messages({
    'array.base': 'Input must be an array',
    'array.min': 'Call history array cannot be empty'
  })
};





// Multipart body fields arrive as strings; Joi converts.
exports.validateAttachRecording = {
  body: Joi.object({
    callHistoryId: Joi.string().trim().hex().length(24).required().messages({
      'any.required': 'callHistoryId is required',
      'string.hex': 'callHistoryId must be a valid id',
      'string.length': 'callHistoryId must be a valid id'
    }),
    durationSec: Joi.number().min(0).optional()
  }).unknown(true)
};

exports.validateGetCallList = {
  body: Joi.object({
    startDate: Joi.date().required().messages({
      'date.base': 'From date must be a valid date'
    }),
    endDate: Joi.date().required().messages({
      'date.base': 'To date must be a valid date',
      'date.greater': 'To date must be greater than from date'
    }),
    userId: Joi.string().trim().required().messages({
      'string.base': 'User ID must be a string',
      'string.empty': 'User ID cannot be empty'
    })
  })
};


exports.validateProductSaleReport={
    body:Joi.object({
      assignedAgent: Joi.string().allow('', null).optional(),
      leadSource: Joi.string().allow('', null).optional(),
      leadStatus:Joi.string().allow('', null).optional(),
      ProductService: Joi.string().allow('', null).optional(),
      startDate: Joi.date().required(),
      endDate: Joi.date().required().min(Joi.ref('startDate'))
    }),
};

