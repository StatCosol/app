import '@angular/compiler';
import { describe, it, expect } from 'vitest';
import { DatePipe } from '@angular/common';
import { AiDocCheckResultComponent } from './ai-doc-check-result.component';
import { AiDocCheckView, toAiDocCheckView } from './ai-doc-check.api';

function headlineFor(view: AiDocCheckView | null) {
  const c = new AiDocCheckResultComponent(new DatePipe('en-IN'));
  c.view = view;
  return { headline: c.headline, tone: c.tone };
}

describe('AiDocCheckResultComponent headline', () => {
  it('does not blame the file when the AI service failed', () => {
    for (const code of ['AI_SERVICE_FAILED', 'AI_SERVICE_ACCOUNT', 'AI_REPLY_UNUSABLE']) {
      // As stored and read back later: no contentRead flag, no extracted fields.
      const view = toAiDocCheckView({
        result: 'PENDING',
        issues: [{ code, severity: 'LOW', message: 'The AI service did not answer.' }],
        extractedFields: null,
      });
      const out = headlineFor(view);
      expect(out.headline).toBe('The AI check did not run.');
      expect(out.tone).toBe('none');
    }
  });

  it('still says the file could not be read when that is the reason', () => {
    const out = headlineFor(
      toAiDocCheckView({
        result: 'PENDING',
        contentRead: false,
        notReadReason: 'Only PDF, PNG and JPEG files are read',
        issues: [{ code: 'AI_NOT_READ', severity: 'LOW', message: 'The file was not read by AI.' }],
      }),
    );
    expect(out.headline).toBe('AI could not read this file (Only PDF, PNG and JPEG files are read).');
  });

  it('shows a tick only for a file that was read and passed', () => {
    const out = headlineFor(
      toAiDocCheckView({ result: 'PASS', contentRead: true, issues: [], summary: 'PF challan for October' }),
    );
    expect(out.tone).toBe('ok');
    expect(out.headline).toBe('PF challan for October ✓');
  });
});
