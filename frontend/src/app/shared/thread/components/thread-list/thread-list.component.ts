import { Component, Input, Output, EventEmitter, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule, DatePipe } from '@angular/common';
import { ThreadListItem } from '../../models/thread.model';

@Component({
  selector: 'app-thread-list',
  standalone: true,
  imports: [CommonModule, DatePipe],
  templateUrl: './thread-list.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styles: [':host button.thread-card { display: block; min-width: 0; overflow: hidden; } .thread-card > div { min-width: 0; }'],
})
export class ThreadListComponent {
  @Input() loading = false;
  @Input() items: ThreadListItem[] = [];
  @Input() selectedId?: string;
  @Output() selected = new EventEmitter<ThreadListItem>();

  statusColor(s: string): string {
    switch (s) {
      case 'OPEN': return 'bg-brand-100 text-brand-700';
      case 'IN_PROGRESS': return 'bg-amber-100 text-amber-700';
      case 'RESPONDED': return 'bg-purple-100 text-purple-700';
      case 'RESOLVED': return 'bg-green-100 text-green-700';
      case 'CLOSED': return 'bg-gray-100 text-gray-600';
      default: return 'bg-gray-100 text-gray-600';
    }
  }

  typeColor(t: string): string {
    switch (t) {
      case 'TECHNICAL': return 'bg-brand-100 text-brand-700';
      case 'COMPLIANCE': return 'bg-teal-100 text-teal-700';
      case 'AUDIT': return 'bg-orange-100 text-orange-700';
      default: return 'bg-gray-100 text-gray-600';
    }
  }
}
