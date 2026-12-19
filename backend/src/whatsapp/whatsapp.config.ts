/**
 * WhatsApp is a business-initiated channel, so every outbound message must be
 * a template Meta has approved. Each alert kind maps to one template; the
 * names below are the defaults the PR proposes, overridable per environment.
 *
 * Every template takes BODY parameters in the order listed in `params`, and
 * (except TEST) one URL button whose dynamic suffix is the deep link path:
 *   https://app.statcosol.com/{{1}}
 */
export const WHATSAPP_ALERTS = {
  DOCUMENT_EXPIRY: {
    template: 'statco_document_expiry',
    params: ['document', 'expiry date'],
    label: 'Document / licence expiry',
  },
  COMPLIANCE_DUE: {
    template: 'statco_compliance_due',
    params: ['task', 'due date'],
    label: 'Compliance due',
  },
  COMPLIANCE_OVERDUE: {
    template: 'statco_compliance_overdue',
    params: ['task', 'due date'],
    label: 'Compliance overdue',
  },
  AUDIT_NC: {
    template: 'statco_audit_correction',
    params: ['document', 'audit'],
    label: 'Audit correction (NC)',
  },
  APPROVAL_REQUEST: {
    template: 'statco_approval_request',
    params: ['request'],
    label: 'Approval request',
  },
  PAYSLIP_AVAILABLE: {
    template: 'statco_payslip_available',
    params: ['month'],
    label: 'Payslip available (ESS)',
  },
  TEST: {
    template: 'statco_test_message',
    params: [] as string[],
    label: 'Test message',
  },
} as const;

export type WhatsAppAlert = keyof typeof WHATSAPP_ALERTS;

export interface WhatsAppConfig {
  enabled: boolean;
  phoneNumberId: string;
  accessToken: string;
  appSecret: string;
  verifyToken: string;
  apiVersion: string;
  language: string;
  defaultCountryCode: string;
  templates: Record<WhatsAppAlert, string>;
}

type Env = Record<string, string | undefined>;

export function readWhatsAppConfig(env: Env = process.env): WhatsAppConfig {
  const s = (k: string, d = '') => String(env[k] ?? d).trim();
  const templates = {} as Record<WhatsAppAlert, string>;
  for (const kind of Object.keys(WHATSAPP_ALERTS) as WhatsAppAlert[])
    templates[kind] = s(
      `WHATSAPP_TEMPLATE_${kind}`,
      WHATSAPP_ALERTS[kind].template,
    );
  return {
    enabled: s('WHATSAPP_ENABLED', 'false').toLowerCase() === 'true',
    phoneNumberId: s('WHATSAPP_PHONE_NUMBER_ID'),
    accessToken: s('WHATSAPP_ACCESS_TOKEN'),
    appSecret: s('WHATSAPP_APP_SECRET'),
    verifyToken: s('WHATSAPP_WEBHOOK_VERIFY_TOKEN'),
    apiVersion: s('WHATSAPP_API_VERSION', 'v21.0'),
    language: s('WHATSAPP_TEMPLATE_LANGUAGE', 'en'),
    defaultCountryCode: s('WHATSAPP_DEFAULT_COUNTRY_CODE', '91'),
    templates,
  };
}

/** What is missing before outbound sends can work (empty = ready). */
export function missingWhatsAppSettings(c: WhatsAppConfig): string[] {
  const missing: string[] = [];
  if (!c.phoneNumberId) missing.push('WHATSAPP_PHONE_NUMBER_ID');
  if (!c.accessToken) missing.push('WHATSAPP_ACCESS_TOKEN');
  if (!/^v\d+\.\d+$/.test(c.apiVersion)) missing.push('WHATSAPP_API_VERSION');
  if (!/^\d+$/.test(c.phoneNumberId) && c.phoneNumberId)
    missing.push('WHATSAPP_PHONE_NUMBER_ID (digits only)');
  return missing;
}
