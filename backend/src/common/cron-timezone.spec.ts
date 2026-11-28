import * as fs from 'fs';
import * as path from 'path';

/**
 * The container runs on UTC. A daily job without an explicit time zone fires
 * 5h30m off from what its schedule reads as, and a reminder "at 9:00" lands
 * mid-afternoon in India. Every-minute and every-N-minute jobs are exempt.
 */
function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts')
      ? [full]
      : [];
  });
}

describe('scheduled jobs', () => {
  it('declare the IST time zone unless they run every few minutes', () => {
    const root = path.join(__dirname, '..');
    const missing: string[] = [];
    for (const file of sourceFiles(root)) {
      const text = fs.readFileSync(file, 'utf8');
      for (const match of text.matchAll(
        /@Cron\(([\s\S]*?)\)[^\n]*\n\s*(?:async\s+)?\w+\(/g,
      )) {
        const args = match[1];
        if (args.includes("timeZone: 'Asia/Kolkata'")) continue;
        const expr = /['"]([^'"]+)['"]/.exec(args)?.[1] ?? '';
        const fields = expr.split(/\s+/);
        // seconds-first six-field form: minute field "*" or "*/N" = frequent.
        const minute = fields.length === 6 ? fields[1] : fields[0];
        if (expr && (minute === '*' || minute.startsWith('*/'))) continue;
        missing.push(`${path.relative(root, file)}: @Cron(${args.trim()})`);
      }
    }
    expect(missing).toEqual([]);
  });
});
