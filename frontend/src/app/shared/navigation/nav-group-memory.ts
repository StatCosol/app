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
    const valid = Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
    return new Set(valid.slice(-1));
  } catch { return new Set(); }
}

export function saveOpenGroups(portal: string, open: Iterable<string>): void {
  try { storage()?.setItem(PREFIX + portal, JSON.stringify([...open])); } catch { /* preference stays in memory */ }
}

/**
 * Flip one group in accordion mode (only one remembered group open per portal).
 * Returns the new expanded state.
 */
export function toggleRememberedGroup(portal: string, label: string, expanded: boolean): boolean {
  const next = !expanded;
  saveOpenGroups(portal, next ? [label] : []);
  return next;
}

/** Toggle one group and collapse all sibling groups in the list. */
export function toggleAccordionGroup<G extends { label: string; expanded?: boolean }>(
  portal: string,
  groups: G[],
  target: G,
): boolean {
  const next = toggleRememberedGroup(portal, target.label, !!target.expanded);
  for (const g of groups) {
    g.expanded = g.label === target.label ? next : false;
  }
  return next;
}

/** Expanded = active route's group, or the single remembered group if none matches. */
export function applyRememberedGroups<G extends { label: string; expanded?: boolean }>(
  portal: string,
  groups: G[],
  isActive: (g: G) => boolean,
): void {
  const open = loadOpenGroups(portal);
  const activeGroup = groups.find(isActive);
  if (activeGroup) {
    for (const g of groups) g.expanded = g === activeGroup;
    return;
  }
  const remembered = groups.find(g => open.has(g.label));
  for (const g of groups) g.expanded = g === remembered;
}
