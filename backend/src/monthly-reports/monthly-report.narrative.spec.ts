import { parsePeriod, previousClosedPeriod } from './monthly-report.facts';
import { sampleFacts } from './monthly-report.test-fixtures';
import {
  allowedNumbers,
  extractNumbers,
  guardNarrative,
  templateNarrative,
  unsupportedNumbers,
} from './monthly-report.narrative';

describe('monthly report number guard', () => {
  const facts = sampleFacts();

  it('extracts numbers with separators and decimals', () => {
    expect(extractNumbers('Score 82.5%, up 7.5 points; 1,200 items')).toEqual([
      '82.5',
      '7.5',
      '1200',
    ]);
  });

  it('accepts prose whose numbers all come from the facts', () => {
    const allowed = allowedNumbers(facts);
    expect(
      unsupportedNumbers(
        'Score rose to 82.5% (up 7.5) with 33 of 40 items on time in November 2026.',
        allowed,
      ),
    ).toEqual([]);
  });

  it('flags invented numbers', () => {
    expect(
      unsupportedNumbers(
        'Score rose to 85% and 41 items were done.',
        allowedNumbers(facts),
      ),
    ).toEqual(['85', '41']);
  });

  it('replaces only the paragraph with an invented number by the template', () => {
    const tpl = templateNarrative(facts);
    const r = guardNarrative(
      {
        whatChanged: 'The score improved to 82.5%.',
        atRisk: 'About 15 renewals are coming up.',
        nextSteps: 'Close the missed items.',
      },
      facts,
    );
    expect(r.narrative.whatChanged).toBe('The score improved to 82.5%.');
    expect(r.narrative.atRisk).toBe(tpl.atRisk);
    expect(r.narrative.nextSteps).toBe('Close the missed items.');
    expect(r.rejected).toEqual([{ key: 'atRisk', numbers: ['15'] }]);
    expect(r.usedAi).toBe(true);
  });

  it('AI off (null) yields the template narrative only', () => {
    const r = guardNarrative(null, facts);
    expect(r.usedAi).toBe(false);
    expect(r.narrative).toEqual(templateNarrative(facts));
  });

  it('the template itself only uses fact numbers', () => {
    const allowed = allowedNumbers(facts);
    const t = templateNarrative(facts);
    for (const text of Object.values(t))
      expect(unsupportedNumbers(text, allowed)).toEqual([]);
  });

  it('template handles a month with no data', () => {
    const empty = sampleFacts({
      complianceScore: null,
      previousScore: null,
      scoreChange: null,
      items: { total: 0, onTime: 0, late: 0, missed: 0 },
      openCorrections: { total: 0, critical: 0, high: 0 },
      returns: { due: 0, filed: 0, filedOnTime: 0 },
      expiries: { windowDays: 60, next60Days: 0, items: [] },
    });
    const t = templateNarrative(empty);
    expect(t.whatChanged).toContain('not available');
    expect(t.nextSteps).toContain('No outstanding actions');
  });
});

describe('monthly report periods', () => {
  it('parses a period', () => {
    expect(parsePeriod('2026-12')).toMatchObject({
      start: '2026-12-01',
      end: '2027-01-01',
      label: 'December 2026',
    });
    expect(() => parsePeriod('2026-13')).toThrow();
  });
  it('previous closed month follows IST', () => {
    // 1 Dec 2026 00:30 IST is still 30 Nov in UTC
    expect(previousClosedPeriod(new Date('2026-11-30T19:00:00Z'))).toBe(
      '2026-11',
    );
    expect(previousClosedPeriod(new Date('2026-01-02T01:30:00Z'))).toBe(
      '2025-12',
    );
  });
});
