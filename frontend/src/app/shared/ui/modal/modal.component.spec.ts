import { TestBed } from '@angular/core/testing';
import { ModalComponent } from './modal.component';

describe('Modal title references', () => {
  it('labels each open dialog with its own stable title', () => {
    TestBed.configureTestingModule({ imports: [ModalComponent] });
    const ids = ['One', 'Two'].map(title => {
      const fixture = TestBed.createComponent(ModalComponent);
      fixture.componentRef.setInput('title', title);
      fixture.componentRef.setInput('isOpen', true);
      fixture.detectChanges();
      const root = fixture.nativeElement;
      const id = root.querySelector('[role="dialog"]').getAttribute('aria-labelledby');
      expect(root.querySelector('#' + id).textContent.trim()).toBe(title);
      return id;
    });
    expect(ids[0]).not.toBe(ids[1]);
  });
});
