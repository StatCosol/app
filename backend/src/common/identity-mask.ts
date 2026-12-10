/**
 * Masks Aadhaar and bank account numbers in text, keeping the last four
 * digits. Used on document text before it is sent to an AI model, and on what
 * the model writes back: an audit needs to know a number is there, never the
 * number itself.
 *
 * It is deliberately narrow. A 12-digit number is masked as Aadhaar only when
 * it passes Aadhaar's own check digit, so UANs, challan numbers and amounts
 * are left alone. A bank account is masked only where the text says it is one,
 * or on a line that carries an IFSC code.
 */

// Verhoeff check digit, as used by Aadhaar.
const D = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 2, 3, 4, 0, 6, 7, 8, 9, 5],
  [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
  [3, 4, 0, 1, 2, 8, 9, 5, 6, 7],
  [4, 0, 1, 2, 3, 9, 5, 6, 7, 8],
  [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
  [6, 5, 9, 8, 7, 1, 0, 4, 3, 2],
  [7, 6, 5, 9, 8, 2, 1, 0, 4, 3],
  [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
  [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
];
const P = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 5, 7, 6, 2, 8, 3, 0, 9, 4],
  [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
  [8, 9, 1, 6, 0, 4, 3, 5, 2, 7],
  [9, 4, 5, 3, 1, 2, 6, 8, 7, 0],
  [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
  [2, 7, 9, 3, 8, 0, 6, 4, 1, 5],
  [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
];

/** Twelve digits, not starting with 0 or 1, with a valid check digit. */
export function isAadhaarNumber(digits: string): boolean {
  if (!/^[2-9]\d{11}$/.test(digits)) return false;
  let c = 0;
  for (let i = 0; i < 12; i++) c = D[c][P[i % 8][Number(digits[11 - i])]];
  return c === 0;
}

/** Every digit but the last four becomes X; spaces and dashes stay. */
function keepLastFour(value: string): string {
  const total = value.replace(/\D/g, '').length;
  let seen = 0;
  return value.replace(/\d/g, (d) => (++seen <= total - 4 ? 'X' : d));
}

const AADHAAR = /(?<!\d[ -]?)\d{4}([ -]?)\d{4}\1\d{4}(?![ -]?\d)/g;
/** "A/c No: 1234…", "Account Number 1234…", "Bank A/c - 1234…". */
const LABELLED_ACCOUNT =
  /((?:a\/c|acct|account|acc)\.?(?:\s*(?:no|number|num|#))?\.?\s*[:\-–]?\s*)(\d(?:[ -]?\d){8,17})(?!\d)/gi;
const IFSC = /\b[A-Z]{4}0[A-Z0-9]{6}\b/;
const LONG_NUMBER = /(?<![\dX])\d{9,18}(?!\d)/g;

export function maskIdentityNumbers(text: string): string {
  if (!text) return text;
  return text
    .split('\n')
    .map((line) => {
      let out = line.replace(AADHAAR, (match) =>
        isAadhaarNumber(match.replace(/\D/g, '')) ? keepLastFour(match) : match,
      );
      out = out.replace(
        LABELLED_ACCOUNT,
        (_match, label: string, number: string) => label + keepLastFour(number),
      );
      // A row of a wage register or bank statement names the bank by IFSC and
      // gives the account with no label beside it.
      if (IFSC.test(out)) out = out.replace(LONG_NUMBER, keepLastFour);
      return out;
    })
    .join('\n');
}
