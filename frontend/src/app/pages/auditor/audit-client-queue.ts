import { AuditorAuditItem } from './auditor-dashboard.dto';

export function groupAuditClients(audits: AuditorAuditItem[]) {
  const groups = new Map<string, { id: string; name: string; audits: AuditorAuditItem[] }>();
  for (const audit of audits) {
    const id = audit.clientId;
    const group = groups.get(id) || { id, name: audit.clientName || 'Client not specified', audits: [] };
    group.audits.push(audit);
    groups.set(id, group);
  }
  return [...groups.values()].map(group => ({
    ...group,
    branches: new Set(group.audits.map(a => a.branchId).filter(Boolean)).size,
    dueDate: group.audits.map(a => a.dueDate).filter(Boolean).sort()[0] || null,
    statuses: [...new Set(group.audits.map(a => a.status))].map(status => ({
      status, count: group.audits.filter(a => a.status === status).length,
    })),
  })).sort((a, b) => a.name.localeCompare(b.name));
}
