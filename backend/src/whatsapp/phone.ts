/**
 * Phone numbers in this app are typed by hand (users.mobile, employees.phone,
 * contractor_employees.phone) and arrive as "98765 43210", "+91-98765-43210",
 * "09876543210", "919876543210" and worse. WhatsApp needs E.164.
 *
 * Returns null when the input cannot be made into a plausible number; callers
 * treat null as "no phone on file" and skip the recipient.
 */
export function normaliseE164(
  raw: string | null | undefined,
  defaultCountryCode = '91',
): string | null {
  if (raw == null) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  // Extensions ("x12", "ext 4") are not dialable on WhatsApp.
  if (/[a-z]/i.test(trimmed)) return null;

  const plus = trimmed.startsWith('+');
  let digits = trimmed.replace(/\D/g, '');
  if (!digits) return null;

  if (plus) return valid(digits);
  if (digits.startsWith('00')) return valid(digits.slice(2));

  const cc = defaultCountryCode.replace(/\D/g, '');
  if (cc === '91') {
    // Indian mobiles: 10 digits starting 6-9; trunk prefix 0 is common.
    if (digits.length === 11 && digits.startsWith('0'))
      digits = digits.slice(1);
    if (digits.length === 10)
      return /^[6-9]/.test(digits) ? `+91${digits}` : null;
    if (
      digits.length === 12 &&
      digits.startsWith('91') &&
      /^[6-9]/.test(digits[2])
    )
      return `+${digits}`;
    return null;
  }
  if (digits.startsWith('0')) digits = digits.slice(1);
  if (digits.startsWith(cc) && digits.length > cc.length + 6)
    return valid(digits);
  return valid(cc + digits);
}

function valid(digits: string): string | null {
  // E.164: max 15 digits, no leading zero in the country code.
  if (digits.length < 8 || digits.length > 15 || digits.startsWith('0'))
    return null;
  return `+${digits}`;
}

/** Last four digits only, for logs and admin screens. */
export function maskPhone(e164: string | null | undefined): string {
  if (!e164) return '';
  const d = e164.replace(/\D/g, '');
  return d.length >= 4 ? `••••${d.slice(-4)}` : '••••';
}
