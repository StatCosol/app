import { Injectable, signal } from '@angular/core';

export interface MenuEntry { label: string; route: string; group: string; }
interface MenuGroupLike { label: string; items?: { label: string; route: string }[]; children?: { label: string; route: string }[]; route?: string; }

/**
 * The role's sidebar publishes its (entitlement-filtered) menu here so the
 * command palette can offer every destination by name — including groups that
 * are collapsed or a sidebar shown in icon-only mode.
 */
@Injectable({ providedIn: 'root' })
export class MenuRegistry {
  readonly entries = signal<MenuEntry[]>([]);

  publish(groups: MenuGroupLike[]): void {
    const seen = new Set<string>();
    const out: MenuEntry[] = [];
    for (const g of groups) {
      const items = g.items ?? g.children ?? (g.route ? [{ label: g.label, route: g.route }] : []);
      for (const item of items) {
        if (!item.route || seen.has(item.route)) continue;
        seen.add(item.route);
        out.push({ label: item.label, route: item.route, group: g.items || g.children ? g.label : '' });
      }
    }
    this.entries.set(out);
  }
}

/** Every route a sidebar menu can reach (groups + collapsed shortcuts). */
export function menuRoutes(groups: MenuGroupLike[], extra: { route: string }[] = []): string[] {
  const routes = new Set<string>();
  for (const g of groups) {
    if (g.route) routes.add(g.route);
    for (const i of g.items ?? g.children ?? []) routes.add(i.route);
  }
  for (const i of extra) routes.add(i.route);
  return [...routes].sort();
}
