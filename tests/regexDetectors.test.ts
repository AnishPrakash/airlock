import { describe, expect, it } from 'vitest';
import { detectCustom, detectRegex } from '../src/pipeline/regexDetectors';
import { verhoeffCheckDigit } from '../src/pipeline/validators';

const types = (text: string) => detectRegex(text).map((s) => `${s.type}:${s.value}`);

const aadhaar = (() => {
  const base = '23456789012';
  const d = base + verhoeffCheckDigit(base);
  return `${d.slice(0, 4)} ${d.slice(4, 8)} ${d.slice(8)}`;
})();

describe('detectRegex', () => {
  it('finds email but not as UPI', () => {
    const t = types('Mail me at priya.k@example.co.in please');
    expect(t).toContain('EMAIL:priya.k@example.co.in');
    expect(t.some((x) => x.startsWith('UPI'))).toBe(false);
  });

  it('finds UPI handles', () => {
    expect(types('Paid to rahul99@okhdfcbank via UPI')).toContain('UPI:rahul99@okhdfcbank');
  });

  it('finds Indian mobiles in common formats', () => {
    expect(types('Call +91 98765 43210')).toContain('PHONE:+91 98765 43210');
    expect(types('ph 9876543210.')).toContain('PHONE:9876543210');
  });

  it('accepts a checksum-valid Aadhaar and rejects an invalid one', () => {
    expect(types(`Aadhaar ${aadhaar}`)).toContain(`AADHAAR:${aadhaar}`);
    const bad = aadhaar.slice(0, -1) + ((Number(aadhaar.slice(-1)) + 1) % 10);
    expect(types(`Aadhaar ${bad}`).some((x) => x.startsWith('AADHAAR'))).toBe(false);
  });

  it('finds PAN and IFSC', () => {
    const t = types('PAN ABCPK1234F, IFSC HDFC0001234');
    expect(t).toContain('PAN:ABCPK1234F');
    expect(t).toContain('IFSC:HDFC0001234');
  });

  it('finds Luhn-valid cards only', () => {
    expect(types('Card 4111 1111 1111 1111 charged')).toContain('CARD:4111 1111 1111 1111');
    expect(types('Ref 4111 1111 1111 1112').some((x) => x.startsWith('CARD'))).toBe(false);
  });

  it('finds account numbers only with context', () => {
    expect(types('A/c No: 50100234567891')).toContain('ACCOUNT:50100234567891');
    expect(types('Account number XX4567891234')).toContain('ACCOUNT:XX4567891234');
    expect(types('Order 50100234567891 shipped').some((x) => x.startsWith('ACCOUNT'))).toBe(false);
  });

  it('finds medical IDs and DOB with context', () => {
    const t = types('UHID: MH-2024-88123\nDOB: 14/03/1989');
    expect(t).toContain('MEDICAL_ID:MH-2024-88123');
    expect(t).toContain('DOB:14/03/1989');
  });

  it('finds policy and claim numbers with context', () => {
    expect(types('LIC PREMIUM POLICY 583920114')).toContain('OTHER_ID:583920114');
    expect(types('Star Health policy no. 11/2026/STR/558213, TPA claim ref CLM88213.')).toEqual(
      expect.arrayContaining(['OTHER_ID:11/2026/STR/558213', 'OTHER_ID:CLM88213']));
    expect(types('Our refund policy is simple').some((x) => x.startsWith('OTHER_ID'))).toBe(false);
  });

  it('does not flag plain amounts and dates', () => {
    expect(types('Spent Rs 4,500 on 12/10/2026 at Zomato')).toEqual([]);
  });
});

describe('detectCustom', () => {
  it('matches whole words case-insensitively', () => {
    const s = detectCustom('Project ORION ships; orion team. Orionx no.', ['Orion']);
    expect(s.map((x) => x.value)).toEqual(['ORION', 'orion']);
  });
});
