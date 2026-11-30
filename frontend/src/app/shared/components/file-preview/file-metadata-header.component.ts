import { Component, Input, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { SharedFilePreviewData } from './file-preview.model';

@Component({
  selector: 'ui-file-metadata-header',
  standalone: true,
  imports: [CommonModule],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <div class="border-b border-gray-200 p-4">
      <div class="flex items-start justify-between gap-4">
        <div class="min-w-0">
          <h3 class="text-base font-semibold text-gray-900 break-words" style="overflow-wrap:anywhere">{{ file?.name || file?.fileName || 'File Preview' }}</h3>
          <div class="mt-1 text-xs text-gray-500 flex flex-wrap gap-x-3 gap-y-1">
            @if (file?.queryType) {
<span>Type: {{ file?.queryType }}</span>
}
            @if (file?.status) {
<span>Status: {{ file?.status }}</span>
}
            @if (file?.uploadedAt) {
<span>Uploaded: {{ $safeNavigationMigration(file?.uploadedAt) | date:'d MMM y, h:mm a' }}</span>
}
            @if (file?.uploaderName) {
<span>By: {{ file?.uploaderName }}</span>
}
            @if ($safeNavigationMigration(file?.fileSize) !== null && $safeNavigationMigration(file?.fileSize) !== undefined) {
<span>Size: {{ formatSize($safeNavigationMigration(file?.fileSize)) }}</span>
}
            @if (file?.dueDate) {
<span>Due: {{ $safeNavigationMigration(file?.dueDate) | date:'d MMM y' }}</span>
}
          </div>
        </div>
        @if (file?.mimeType) {
<span class="rounded-full bg-gray-100 text-gray-700 text-[10px] font-semibold px-2 py-1 uppercase">
          {{ file?.mimeType }}
        </span>
}
      </div>
    </div>
  `,
})
export class FileMetadataHeaderComponent {
  @Input() file: SharedFilePreviewData | null = null;

  formatSize(size: number | null | undefined): string {
    if (!size || size <= 0) return '-';
    if (size < 1024) return `${size} B`;
    if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
    return `${(size / (1024 * 1024)).toFixed(1)} MB`;
  }
}
