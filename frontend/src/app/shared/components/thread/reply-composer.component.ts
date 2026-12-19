import { IconComponent } from '../../ui/icon/icon.component';
import { Component, EventEmitter, Input, Output, ChangeDetectionStrategy } from '@angular/core';

import { FormsModule } from '@angular/forms';

@Component({
  selector: 'ui-reply-composer',
  standalone: true,
  imports: [IconComponent, FormsModule],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <div class="border border-gray-200 rounded-lg bg-white p-3">
      <textarea autocomplete="off"
        id="reply-text"
        name="replyText"
        [(ngModel)]="text"
        [placeholder]="placeholder"
        rows="3"
        class="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm"
      ></textarea>
      <div class="flex justify-between items-center mt-2">
        <span class="text-xs text-gray-400">{{ text.length }}/{{ maxLength }}</span>
        <button type="button" class="compact-action px-3 py-2 rounded-lg bg-brand-700 text-white text-sm font-semibold disabled:opacity-60" [disabled]="busy || !text.trim()" (click)="submit()" title="Send Reply" aria-label="Send Reply" data-action-label="Send Reply" data-action-icon="send"><ui-icon name="send" [size]="20" /><span class="compact-action-label">
          {{ busy ? 'Sending...' : 'Send Reply' }}
        </span></button>
      </div>
    </div>
  `,
})
export class ReplyComposerComponent {
  @Input() placeholder = 'Type your reply...';
  @Input() maxLength = 2000;
  @Input() busy = false;
  @Output() send = new EventEmitter<string>();

  text = '';

  submit(): void {
    const value = this.text.trim();
    if (!value) return;
    this.send.emit(value);
    this.text = '';
  }
}
