import * as path from 'path';
import { sanitizeUploadBaseName, uniqueUploadDiskName } from './safe-upload';

describe('Upload filename cleanup', () => {
  it.each([
    ['report.pdf', 'report'],
    ['__ .-Report- .__ .PDF', 'Report'],
    ['my   report (final).pdf', 'my_report_final'],
    ['return.part-1_v2.pdf', 'return.part-1_v2'],
    ['.env', 'env'],
    ['---__...pdf', 'upload'],
    ['', 'upload'],
    ['వేతనం.pdf', 'upload'],
    ['../outside/report.pdf', 'report'],
    [path.join('folder', 'report.pdf'), 'report'],
  ])('preserves cleanup for %s', (input, expected) => {
    expect(sanitizeUploadBaseName(input)).toBe(expected);
  });

  it('handles long internal punctuation without trailing-regex backtracking', () => {
    expect(sanitizeUploadBaseName('a' + '-'.repeat(100_000) + 'b.pdf')).toBe(
      'a' + '-'.repeat(79),
    );
  });

  it('trims long punctuation edges and handles an entirely empty stem', () => {
    expect(
      sanitizeUploadBaseName(
        '-'.repeat(100_000) + 'report' + '-'.repeat(100_000) + '.pdf',
      ),
    ).toBe('report');
    expect(sanitizeUploadBaseName('-'.repeat(100_000) + '.pdf')).toBe('upload');
  });

  it('keeps the existing trim-before-truncate behavior at the length limit', () => {
    expect(sanitizeUploadBaseName('_' + 'a'.repeat(79) + '-b.pdf')).toBe(
      'a'.repeat(79) + '-',
    );
    expect(sanitizeUploadBaseName('a'.repeat(80) + '.pdf')).toHaveLength(80);
  });

  it('matches existing cleanup for a deterministic set of ordinary filenames', () => {
    const legacy = (filename: string) => {
      const base = path.basename(filename || 'upload');
      const dot = base.lastIndexOf('.');
      const stem = dot > 0 ? base.slice(0, dot) : base;
      return (
        stem
          .replace(/[^a-zA-Z0-9._-]/g, '_')
          .replace(/_+/g, '_')
          .replace(/^[_ .-]+|[_ .-]+$/g, '')
          .slice(0, 80) || 'upload'
      );
    };
    const alphabet = 'Ab09_.- /\\()é';
    let seed = 1234;
    for (let i = 0; i < 500; i++) {
      let filename = '';
      for (let n = 0; n < i % 130; n++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        filename += alphabet[seed % alphabet.length];
      }
      filename += '.pdf';
      expect(sanitizeUploadBaseName(filename)).toBe(legacy(filename));
    }
  });

  it('keeps generated disk names unique and within their target directory', () => {
    const input = '../../' + 'a' + '-'.repeat(100_000) + 'b.PDF';
    const first = uniqueUploadDiskName(input, 'test/fixture');
    const second = uniqueUploadDiskName(input, 'test/fixture');
    expect(first).not.toBe(second);
    expect(first).toMatch(/^test_fixture_\d+_[0-9a-f-]{36}_a-{79}\.pdf$/);
    expect(path.basename(first)).toBe(first);
    expect(first).not.toMatch(/[/\\]/);
  });
});
