/**
 * Remembers which sidebar groups a user keeps open, per portal.
 *
 * A group is shown expanded when the user pinned it open, or when it holds the
 * current page. Collapsing a group un-pins it. Storage can be disabled
 * (private mode, policy), so every access is wrapped and failure only means
 * the preference lasts for this page view.
 */
const PREFIX = 'statco.nav.openGroups.';

function storage(): Storage | null {
  try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; }
}

export function loadOpenGroups(portal: string): Set<string> {
  try {
    const raw = storage()?.getItem(PREFIX + portal);
    const parsed = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : []);
  } catch { return new Set(); }
}

export function saveOpenGroups(portal: string, open: Iterable<string>): void {
  try { storage()?.setItem(PREFIX + portal, JSON.stringify([...open])); } catch { /* preference stays in memory */ }
}

/** Flip one group and persist the pinned set. Returns the new expanded state. */
export function toggleRememberedGroup(portal: string, label: string, expanded: boolean): boolean {
  const open = loadOpenGroups(portal);
  const next = !expanded;
  if (next) open.add(label); else open.delete(label);
  saveOpenGroups(portal, open);
  return next;
}

/** Expanded = pinned by the user, or contains the active page. */
export function applyRememberedGroups<G extends { label: string; expanded?: boolean }>(portal: string, groups: G[], isActive: (g: G) => boolean): void {
  const open = loadOpenGroups(portal);
  for (const g of groups) g.expanded = open.has(g.label) || isActive(g);
}
