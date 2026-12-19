import { DOCUMENT } from '@angular/common';
import { Inject, Injectable, NgZone, OnDestroy } from '@angular/core';

/** One document-level tooltip, outside scrolling cards and modal stacking contexts. */
@Injectable({ providedIn: 'root' })
export class ActionTooltipService implements OnDestroy {
  private owner: HTMLElement | null = null;
  private tooltip: HTMLElement | null = null;
  private cleanup: (() => void)[] = [];
  private observer?: MutationObserver;
  private readonly id = 'statco-action-description';

  constructor(@Inject(DOCUMENT) private document: Document, private zone: NgZone) {}

  start(): void {
    const win = this.document.defaultView;
    if (!win || this.tooltip) return;
    this.zone.runOutsideAngular(() => {
      const tip = this.document.createElement('div');
      tip.id = this.id;
      tip.className = 'statco-action-tooltip';
      tip.setAttribute('role', 'tooltip');
      tip.setAttribute('popover', 'manual');
      tip.hidden = true;
      this.document.body.append(tip);
      this.tooltip = tip;
      this.document.documentElement.classList.add('action-tooltips-ready');
      const listen = (target: EventTarget, name: string, handler: EventListener) => {
        target.addEventListener(name, handler, true);
        this.cleanup.push(() => target.removeEventListener(name, handler, true));
      };
      const enter = (event: Event) => {
        if (event instanceof PointerEvent && event.pointerType === 'touch') return;
        const target = event.target instanceof Element
          ? event.target.closest<HTMLElement>('button.compact-action, a.compact-action, button.ui-icon-action, a.ui-icon-action') : null;
        if (target) this.show(target);
      };
      listen(this.document, 'pointerover', enter);
      listen(this.document, 'focusin', enter);
      listen(this.document, 'pointerout', event => {
        const next = (event as PointerEvent).relatedTarget;
        if (next instanceof Node && this.owner?.contains(next)) return;
        if (this.owner !== this.document.activeElement) this.hide();
      });
      listen(this.document, 'focusout', () => this.hide());
      listen(this.document, 'pointerdown', () => this.hide());
      listen(this.document, 'keydown', event => {
        if ((event as KeyboardEvent).key === 'Escape') this.hide();
      });
      listen(this.document, 'scroll', () => this.hide());
      listen(win, 'resize', () => this.hide());
      this.observer = new MutationObserver(records => {
        if (this.owner && !this.owner.isConnected) this.hide();
        else if (this.owner && records.some(record => record.type === 'attributes' && record.target === this.owner)) {
          this.show(this.owner);
        }
      });
      this.observer.observe(this.document.body, {
        childList: true, subtree: true, attributes: true,
        attributeFilter: ['data-action-label', 'aria-label', 'title'],
      });
    });
  }

  private show(target: HTMLElement): void {
    if (this.owner !== target) this.hide();
    const label = target.getAttribute('data-action-label') || target.getAttribute('aria-label') || target.title;
    const tip = this.tooltip;
    const win = this.document.defaultView;
    if (!label?.trim() || !tip || !win) { this.hide(); return; }
    if (this.owner === target && tip.textContent === label) return;
    this.owner = target;
    tip.textContent = label;
    tip.hidden = false;
    // Native top layer also escapes overflow:hidden and native dialog boundaries.
    if (typeof tip.showPopover === 'function') tip.showPopover();
    const bounds = target.getBoundingClientRect();
    const size = tip.getBoundingClientRect();
    const left = Math.max(8, Math.min(bounds.left + (bounds.width - size.width) / 2, win.innerWidth - size.width - 8));
    const above = bounds.top - size.height - 8;
    const top = Math.max(8, Math.min(above >= 8 ? above : bounds.bottom + 8, win.innerHeight - size.height - 8));
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
    const descriptions = (target.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean);
    target.setAttribute('aria-describedby', [...new Set([...descriptions, this.id])].join(' '));
  }

  private hide(): void {
    if (this.owner) {
      const ids = (this.owner.getAttribute('aria-describedby') || '').split(/\s+/).filter(id => id && id !== this.id);
      if (ids.length) this.owner.setAttribute('aria-describedby', ids.join(' '));
      else this.owner.removeAttribute('aria-describedby');
    }
    this.owner = null;
    if (this.tooltip) {
      if (typeof this.tooltip.hidePopover === 'function') this.tooltip.hidePopover();
      this.tooltip.hidden = true;
    }
  }

  ngOnDestroy(): void {
    this.hide();
    this.cleanup.forEach(remove => remove());
    this.cleanup = [];
    this.observer?.disconnect();
    this.tooltip?.remove();
    this.tooltip = null;
    this.document.documentElement.classList.remove('action-tooltips-ready');
  }
}
