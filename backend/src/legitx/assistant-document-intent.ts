export interface DocumentIntent {
  kind:
    | 'APPOINTMENT'
    | 'PAYSLIP'
    | 'FNF'
    | 'LIBRARY'
    | 'CONTRACTOR'
    | 'AUDIT_EVIDENCE';
  category?: string;
  subCategory?: string;
  employeeName?: string;
  branchName?: string;
  month?: number;
  year?: number;
  latest?: boolean;
  contractorName?: string;
  pending?: boolean;
  nonComplianceId?: string;
  variant?: 'CERTIFICATE' | 'RENEWAL' | 'CHALLAN' | 'ACKNOWLEDGEMENT';
}

// Deterministic read vocabulary: document requests never go to the language model.
export function documentIntent(request: string): DocumentIntent | null {
  // Only the short deterministic lookup grammar belongs here.
  if (request.length > 4096) return null;
  const text = request.trim().replace(/\s+/g, ' ').replace(/[’]/g, "'");
  const years = text.match(/\b20\d{2}\b/g) || [];
  const monthNames =
    text.match(
      /\b(?:january|february|march|april|may|june|july|august|september|october|november|december)\b/gi,
    ) || [];
  if (
    years.length > 1 ||
    monthNames.length > 1 ||
    (/\blast month\b/i.test(text) && (years.length || monthNames.length))
  )
    return null;
  if (
    !/^(show|open|view|find)\b/i.test(text) ||
    /\b(upload|replace|delete|approve|reject|close|publish|share|send|post|change|update|edit)\b/i.test(
      text,
    )
  )
    return null;
  const months = [
    'january',
    'february',
    'march',
    'april',
    'may',
    'june',
    'july',
    'august',
    'september',
    'october',
    'november',
    'december',
  ];
  const employee = new RegExp(
    "^(?:show|open|view|find)\\s+(.+?)(?:'s)?\\s+(?:(last|latest)\\s+)?(appointment letter|payslip|f&f(?: settlement)?(?: statement)?)(?:\\s+(?:for\\s+)?(" +
      months.join('|') +
      ')(?:\\s+(20\\d{2}))?|\\s+(?:for\\s+)?(20\\d{2}|last month))?\\.?$',
    'i',
  ).exec(text);
  if (employee) {
    // An explicit period must not silently become a latest-period lookup.
    if (employee[2] && (employee[4] || employee[6])) return null;
    return {
      kind: /appointment/i.test(employee[3])
        ? 'APPOINTMENT'
        : /payslip/i.test(employee[3])
          ? 'PAYSLIP'
          : 'FNF',
      employeeName: employee[1].replace(/'s$/i, '').trim(),
      latest: !!employee[2],
      month: employee[4]
        ? months.indexOf(employee[4].toLowerCase()) + 1
        : undefined,
      year: years[0] ? Number(years[0]) : undefined,
    };
  }
  const contractor =
    /^(?:show|open|view|find) (?:the )?contractor (.+?) (pending )?documents\.?$/i.exec(
      text,
    );
  if (contractor)
    return {
      kind: 'CONTRACTOR',
      contractorName: contractor[1].replace(/'s$/i, '').trim(),
      pending: !!contractor[2],
    };
  const evidence =
    /^(?:show|open|view|find)\s+(?:the\s+)?(?:audit\s+)?evidence\s+(?:uploaded\s+)?for\s+(?:this\s+)?(?:non-compliance|non compliance|NC)(?:\s+([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}))?\.?$/i.exec(
      text,
    );
  if (evidence)
    return {
      kind: 'AUDIT_EVIDENCE',
      nonComplianceId: evidence[1]?.toLowerCase(),
    };
  let intent: DocumentIntent | null = null;
  if (/\bPF (challan|acknowledgement|acknowledgment)\b/i.test(text))
    intent = {
      kind: 'LIBRARY',
      category: 'RETURN',
      subCategory: 'PF',
      variant: /\bchallan\b/i.test(text) ? 'CHALLAN' : 'ACKNOWLEDGEMENT',
    };
  else if (/\bESI (challan|acknowledgement|acknowledgment)\b/i.test(text))
    intent = {
      kind: 'LIBRARY',
      category: 'RETURN',
      subCategory: 'ESI',
      variant: /\bchallan\b/i.test(text) ? 'CHALLAN' : 'ACKNOWLEDGEMENT',
    };
  else if (/\bbonus register\b/i.test(text))
    intent = { kind: 'LIBRARY', category: 'REGISTER', subCategory: 'BONUS' };
  else if (/\baudit report\b/i.test(text))
    intent = { kind: 'LIBRARY', category: 'AUDIT_REPORT' };
  else if (
    /\b(shops|establishment)\b.*\b(registration|license|renewal)\b/i.test(text)
  )
    intent = {
      kind: 'LIBRARY',
      category: 'LICENSE',
      subCategory: 'SHOPS',
      variant: /\brenewal\b/i.test(text) ? 'RENEWAL' : 'CERTIFICATE',
    };
  if (!intent) return null;

  intent.month =
    months.findIndex((month) => new RegExp(`\\b${month}\\b`, 'i').test(text)) +
      1 || undefined;
  const year = /\b(20\d{2})\b/.exec(text);
  intent.year = year ? Number(year[1]) : undefined;
  const start = text.search(/\bfor /i);
  let withoutBranch = text;
  if (start !== -1) {
    const tail = text.slice(start + 4);
    const end = tail.search(/ branch\b/i);
    if (end > 0) {
      intent.branchName = tail.slice(0, end);
      withoutBranch = text.slice(0, start) + tail.slice(end + ' branch'.length);
    }
  }
  // Reject context we cannot resolve rather than silently opening another entity's file.
  const remaining = withoutBranch
    .replace(/^(show|open|view|find)\s+(?:the\s+)?/i, '')
    .replace(
      /(?:PF|ESI) (?:challan|acknowledgement|acknowledgment)|(?:Form A )?bonus register|audit report|(?:shops (?:and |& )?)?establishment (?:registration|license|renewal)|shops (?:registration|license|renewal)/gi,
      '',
    )
    .replace(/\b(?:for\s+)?last month\b/i, '')
    .replace(
      new RegExp(
        `\\b(?:for\\s+)?(${months.join('|')})(?:\\s+20\\d{2})?\\b`,
        'i',
      ),
      '',
    )
    .replace(/\b20\d{2}\b/g, '')
    .replace(/[.?,]/g, '')
    .trim();
  if (remaining) return null;
  return intent;
}
