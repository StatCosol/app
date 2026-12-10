import { isAadhaarNumber, maskIdentityNumbers } from './identity-mask';

// Test values only: 12-digit numbers built to pass the Verhoeff check digit.
const VALID = ['234123412346', '999999990019', '499118665246'];

describe('identity number masking', () => {
  it('recognises an Aadhaar number by its check digit', () => {
    for (const n of VALID) expect(isAadhaarNumber(n)).toBe(true);
    expect(isAadhaarNumber('234123412345')).toBe(false);
    // Aadhaar never starts with 0 or 1.
    expect(isAadhaarNumber('123412341234')).toBe(false);
    expect(isAadhaarNumber('23412341234')).toBe(false);
    expect(isAadhaarNumber('2341234123467')).toBe(false);
    expect(isAadhaarNumber('2341 2341 2346')).toBe(false);
  });

  it('masks an Aadhaar number however it is spaced, keeping the last four', () => {
    expect(maskIdentityNumbers('Aadhaar: 234123412346')).toBe(
      'Aadhaar: XXXXXXXX2346',
    );
    expect(maskIdentityNumbers('UID 2341 2341 2346, verified')).toBe(
      'UID XXXX XXXX 2346, verified',
    );
    expect(maskIdentityNumbers('9999-9999-0019')).toBe('XXXX-XXXX-0019');
    expect(maskIdentityNumbers('Ravi|499118665246|Fitter')).toBe(
      'Ravi|XXXXXXXX5246|Fitter',
    );
  });

  it('leaves other 12-digit numbers alone', () => {
    // A UAN, a challan reference and an amount: none passes the check digit.
    const text =
      'UAN 100234567891 TRRN 331260001234 Amount 000001234500 Period 2026-11';
    expect(maskIdentityNumbers(text)).toBe(text);
    // Part of a longer number is not an Aadhaar number.
    expect(maskIdentityNumbers('Ref 2341234123469')).toBe('Ref 2341234123469');
    expect(maskIdentityNumbers('2341 2341 2346 7788')).toBe(
      '2341 2341 2346 7788',
    );
  });

  it('masks a bank account where the text says it is one', () => {
    expect(maskIdentityNumbers('A/c No: 50100123456789')).toBe(
      'A/c No: XXXXXXXXXX6789',
    );
    expect(maskIdentityNumbers('Bank Account Number 3312 5678 9012')).toBe(
      'Bank Account Number XXXX XXXX 9012',
    );
    expect(maskIdentityNumbers('Salary a/c - 001234567890123')).toBe(
      'Salary a/c - XXXXXXXXXXX0123',
    );
    expect(maskIdentityNumbers('ACCOUNT NO.917020012345678')).toBe(
      'ACCOUNT NO.XXXXXXXXXXX5678',
    );
  });

  it('masks the account on a line that carries an IFSC code', () => {
    expect(
      maskIdentityNumbers(
        '12 | Ravi Kumar | HDFC0001234 | 50100123456789 | 18,500',
      ),
    ).toBe('12 | Ravi Kumar | HDFC0001234 | XXXXXXXXXX6789 | 18,500');
    // The next line has no IFSC and no label: it is left as it is.
    expect(
      maskIdentityNumbers('SBIN0004321 30123456789\nChallan 30123456789'),
    ).toBe('SBIN0004321 XXXXXXX6789\nChallan 30123456789');
  });

  it('keeps a UAN or a reference that shares a row with an IFSC code', () => {
    expect(
      maskIdentityNumbers('UAN 100234567891 | HDFC0001234 | 50100123456789'),
    ).toBe('UAN 100234567891 | HDFC0001234 | XXXXXXXXXX6789');
    // No labels at all: only the number beside the code is the account.
    expect(
      maskIdentityNumbers(
        '7 | Ravi | 100234567891 | 4512345678 | 50100123456789 | HDFC0001234 | 18,500',
      ),
    ).toBe(
      '7 | Ravi | 100234567891 | 4512345678 | XXXXXXXXXX6789 | HDFC0001234 | 18,500',
    );
    expect(
      maskIdentityNumbers('SBIN0004321 UTR No: 426112345678 A/c 30123456789'),
    ).toBe('SBIN0004321 UTR No: 426112345678 A/c XXXXXXX6789');
    // A name that happens to end like a label is not a label.
    expect(maskIdentityNumbers('Sandip 50100123456789 HDFC0001234')).toBe(
      'Sandip XXXXXXXXXX6789 HDFC0001234',
    );
    // Nothing but a labelled reference beside the code: nothing is masked.
    expect(maskIdentityNumbers('Challan No 331260001234 SBIN0004321')).toBe(
      'Challan No 331260001234 SBIN0004321',
    );
  });

  it('does not touch what is not an identity number', () => {
    const text = [
      'Licence No. TS/FAC/2026/004512 valid till 31-12-2026',
      'Total wages 12,45,300.00 for 140 workers',
      'Mobile 9876543210, PF code APHYD0012345000',
      'Accounts department approved the register',
      'Account opened on 2026-11-01',
    ].join('\n');
    expect(maskIdentityNumbers(text)).toBe(text);
    expect(maskIdentityNumbers('')).toBe('');
  });

  it('masks every occurrence and is safe to run twice', () => {
    const once = maskIdentityNumbers(
      'A 234123412346 B 999999990019\nA/c: 50100123456789',
    );
    expect(once).toBe('A XXXXXXXX2346 B XXXXXXXX0019\nA/c: XXXXXXXXXX6789');
    expect(maskIdentityNumbers(once)).toBe(once);
  });
});
