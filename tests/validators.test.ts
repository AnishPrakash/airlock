import { describe, expect, it } from 'vitest';
import { luhnValid, verhoeffCheckDigit, verhoeffValid } from '../src/pipeline/validators';

describe('verhoeff', () => {
  it('round-trips generated check digits', () => {
    for (const base of ['23456789012', '98765432101', '50000000000', '71234567891']) {
      const full = base + verhoeffCheckDigit(base);
      expect(verhoeffValid(full)).toBe(true);
      const wrong = base + ((verhoeffCheckDigit(base) + 1) % 10);
      expect(verhoeffValid(wrong)).toBe(false);
    }
  });
  it('catches adjacent transpositions', () => {
    const base = '23456789012';
    const full = base + verhoeffCheckDigit(base);
    const swapped = full[1] + full[0] + full.slice(2);
    expect(verhoeffValid(swapped)).toBe(false);
  });
});

describe('luhn', () => {
  it('accepts standard test cards', () => {
    expect(luhnValid('4111 1111 1111 1111')).toBe(true);
    expect(luhnValid('5500-0000-0000-0004')).toBe(true);
  });
  it('rejects random numbers', () => {
    expect(luhnValid('4111 1111 1111 1112')).toBe(false);
    expect(luhnValid('1234')).toBe(false);
  });
});
