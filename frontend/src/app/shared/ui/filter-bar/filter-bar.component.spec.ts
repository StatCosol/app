import { describe, expect, it, vi } from 'vitest';
import { FilterBarComponent } from './filter-bar.component';

describe('FilterBarComponent', () => {
  it('defaults to accessible label and clear enabled, and emits cleared events', () => {
    const component = new FilterBarComponent();
    expect(component.ariaLabel).toBe('Filter controls');
    expect(component.activeCount).toBe(0);
    expect(component.showClear).toBe(true);

    const clearedSpy = vi.fn();
    component.cleared.subscribe(clearedSpy);
    component.activeCount = 3;
    component.cleared.emit();

    expect(clearedSpy).toHaveBeenCalledTimes(1);
  });
});
