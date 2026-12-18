import '@angular/compiler';
import { describe, expect, it } from 'vitest';
import { ModalComponent } from './modal.component';

describe('Modal identifiers', () => {
  it('assigns a distinct stable title ID to each instance', () => {
    const first = new ModalComponent();
    const id = first.modalUid;
    const second = new ModalComponent();
    expect(id).toBeTruthy();
    expect(second.modalUid).not.toBe(id);
    expect(first.modalUid).toBe(id);
  });
});
