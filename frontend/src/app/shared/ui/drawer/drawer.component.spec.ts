import '@angular/compiler';
import { describe, expect, it, vi } from 'vitest';
import { DrawerComponent } from './drawer.component';

describe('DrawerComponent', () => {
  it('resolves responsive size classes and respects closeOnEscape', () => {
    const component = new DrawerComponent();
    expect(component.panelClasses).toBe('max-w-xl');

    component.size = 'lg';
    expect(component.panelClasses).toBe('max-w-2xl');

    const closedSpy = vi.fn();
    component.closed.subscribe(closedSpy);

    // Closed drawer ignores Escape
    component.isOpen = false;
    component.onEscapeKey();
    expect(closedSpy).not.toHaveBeenCalled();

    // Open drawer emits closed on Escape when closeOnEscape is true
    component.isOpen = true;
    component.onEscapeKey();
    expect(closedSpy).toHaveBeenCalledTimes(1);

    // Escape ignored when closeOnEscape is false
    component.closeOnEscape = false;
    component.onEscapeKey();
    expect(closedSpy).toHaveBeenCalledTimes(1);
  });
});
