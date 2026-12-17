'use strict';

const { last10 } = require('../phone');

describe('last10', () => {
  test('plain 10-digit number is returned as-is', () => {
    expect(last10('9876543210')).toBe('9876543210');
  });

  test('+91 prefix and separators are stripped', () => {
    expect(last10('+91 98765-43210')).toBe('9876543210');
  });

  test('leading 0 is stripped', () => {
    expect(last10('09876543210')).toBe('9876543210');
  });

  test('short numbers are kept as their digits', () => {
    expect(last10('12345')).toBe('12345');
  });

  test('empty / null / undefined return empty string', () => {
    expect(last10('')).toBe('');
    expect(last10(null)).toBe('');
    expect(last10(undefined)).toBe('');
  });

  test('numbers passed as Number work', () => {
    expect(last10(9876543210)).toBe('9876543210');
  });
});
