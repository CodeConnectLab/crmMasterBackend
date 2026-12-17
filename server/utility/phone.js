'use strict';

/**
 * Strip non-digits and return the last 10 digits for phone matching.
 * '+91 98765-43210', '09876543210' and '9876543210' all normalize to '9876543210'.
 */
function last10(num) {
  if (!num) return '';
  const digits = String(num).replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

module.exports = { last10 };
