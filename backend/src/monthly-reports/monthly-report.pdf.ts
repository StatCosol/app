import PDFDocument from 'pdfkit';
import { MonthFacts, ScorePoint } from './monthly-report.facts';
import { Narrative } from './monthly-report.narrative';

const INK = '#193B35';
const TEXT = '#263B43';
const MUTED = '#6B7C80';
const ACCENT = '#0F766E';
const GRID = '#D9E2E1';

export interface MonthlyReportPdfInput {
  facts: MonthFacts;
  narrative: Narrative;
  status: string;
  approvedAt?: Date | string | null;
}

/** Facts table rows shared by the PDF, the email and the in-app page. */
export function factRows(facts: MonthFacts): Array<[string, string]> {
  const v = (x: number | null, s = '%') => (x === null ? '—' : `${x}${s}`);
  const ch =
    facts.scoreChange === null
      ? '—'
      : `${facts.scoreChange > 0 ? '+' : ''}${facts.scoreChange} pts`;
  const rows: Array<[string, string]> = [
    ['Compliance score', v(facts.complianceScore)],
    ['Change vs previous month', ch],
    [
      'Items on time / late / missed',
      `${facts.items.onTime} / ${facts.items.late} / ${facts.items.missed} of ${facts.items.total}`,
    ],
    [
      'Open audit corrections',
      `${facts.openCorrections.total} (${facts.openCorrections.critical} critical, ${facts.openCorrections.high} high)`,
    ],
    ['Audits completed', String(facts.audits.completed)],
    ['Registrations expiring in 60 days', String(facts.expiries.next60Days)],
    [
      'Returns filed / due',
      `${facts.returns.filed} / ${facts.returns.due} (${facts.returns.filedOnTime} on time)`,
    ],
    [
      'Helpdesk SLA met',
      `${v(facts.helpdesk.slaPercent)} (${facts.helpdesk.metSla} of ${facts.helpdesk.withSla})`,
    ],
    [
      'Payroll runs on time',
      `${facts.payroll.onTime} of ${facts.payroll.runs}`,
    ],
  ];
  if (facts.kind === 'CEO')
    rows.unshift(['Active clients', String(facts.clients)]);
  for (const s of facts.sections)
    for (const r of s.rows)
      rows.push([`${s.title}: ${r.label}`, String(r.value)]);
  return rows;
}

function heading(doc: PDFKit.PDFDocument, text: string) {
  doc
    .moveDown(0.6)
    .font('Helvetica-Bold')
    .fontSize(12)
    .fillColor(INK)
    .text(text);
  doc.moveDown(0.2).font('Helvetica').fontSize(10).fillColor(TEXT);
}

function table(
  doc: PDFKit.PDFDocument,
  head: string[],
  rows: string[][],
  widths: number[],
) {
  const x0 = doc.page.margins.left;
  const draw = (cells: string[], bold: boolean) => {
    if (doc.y > doc.page.height - 80) doc.addPage();
    const y = doc.y;
    let h = 0;
    cells.forEach((c, i) => {
      const x = x0 + widths.slice(0, i).reduce((a, b) => a + b, 0);
      doc
        .font(bold ? 'Helvetica-Bold' : 'Helvetica')
        .fontSize(9)
        .fillColor(TEXT);
      h = Math.max(h, doc.heightOfString(c, { width: widths[i] - 8 }));
      doc.text(c, x + 4, y + 3, { width: widths[i] - 8 });
    });
    doc.y = y + h + 6;
    doc
      .moveTo(x0, doc.y)
      .lineTo(x0 + widths.reduce((a, b) => a + b, 0), doc.y)
      .strokeColor(GRID)
      .stroke();
  };
  draw(head, true);
  rows.forEach((r) => draw(r, false));
  doc.x = x0;
  doc.moveDown(0.3);
}

function trendChart(doc: PDFKit.PDFDocument, trend: ScorePoint[]) {
  const x0 = doc.page.margins.left;
  const w = 480;
  const h = 110;
  if (doc.y + h + 30 > doc.page.height - 60) doc.addPage();
  const y0 = doc.y + 5;
  const bw = w / trend.length;
  trend.forEach((p, i) => {
    const x = x0 + i * bw + 10;
    const bh = p.score === null ? 0 : (p.score / 100) * h;
    doc
      .rect(x, y0 + h - bh, bw - 20, bh)
      .fill(i === trend.length - 1 ? ACCENT : '#99C9C3');
    doc
      .fillColor(TEXT)
      .fontSize(8)
      .text(p.score === null ? '—' : `${p.score}%`, x, y0 + h - bh - 11, {
        width: bw - 20,
        align: 'center',
      });
    doc
      .fillColor(MUTED)
      .text(p.period, x, y0 + h + 3, { width: bw - 20, align: 'center' });
  });
  doc
    .moveTo(x0, y0 + h)
    .lineTo(x0 + w, y0 + h)
    .strokeColor(GRID)
    .stroke();
  doc.x = x0;
  doc.y = y0 + h + 18;
}

export function renderMonthlyReportPdf(
  input: MonthlyReportPdfInput,
): Promise<Buffer> {
  const { facts, narrative } = input;
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: 50,
      info: { Title: `Monthly compliance report ${facts.period}` },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const title =
      facts.kind === 'CLIENT'
        ? facts.clientName
        : 'StatCo portfolio — CEO report';
    doc
      .font('Helvetica-Bold')
      .fontSize(18)
      .fillColor(INK)
      .text('Monthly Compliance Report');
    doc
      .font('Helvetica')
      .fontSize(11)
      .fillColor(TEXT)
      .text(`${title} · ${facts.periodLabel}`);
    if (input.status === 'DRAFT')
      doc
        .fillColor('#B91C1C')
        .fontSize(9)
        .text('DRAFT — not yet approved for release');
    doc
      .fillColor(MUTED)
      .fontSize(8)
      .text(
        'All figures are computed from StatCo records; text is written around them and checked against them.',
      );

    heading(doc, 'What changed');
    doc.text(narrative.whatChanged);
    heading(doc, "What's at risk");
    doc.text(narrative.atRisk);
    heading(doc, 'What to do next');
    doc.text(narrative.nextSteps);

    heading(doc, 'Key facts');
    table(
      doc,
      ['Measure', 'Value'],
      factRows(facts).map(([a, b]) => [a, b]),
      [260, 235],
    );

    heading(doc, 'Compliance score — last six months');
    trendChart(doc, facts.trend);

    if (facts.kind === 'CLIENT') {
      if (facts.byBranch.length) {
        heading(doc, 'Items by branch');
        table(
          doc,
          ['Branch', 'Total', 'On time', 'Late', 'Missed'],
          facts.byBranch.map((b) => [
            b.branchName,
            String(b.total),
            String(b.onTime),
            String(b.late),
            String(b.missed),
          ]),
          [215, 70, 70, 70, 70],
        );
      }
      if (facts.audits.keyFindings.length) {
        heading(doc, 'Key audit findings');
        table(
          doc,
          ['Branch', 'Risk', 'Finding'],
          facts.audits.keyFindings.map((f) => [
            f.branchName,
            f.risk,
            f.observation,
          ]),
          [120, 70, 305],
        );
      }
      if (facts.expiries.items.length) {
        heading(doc, 'Upcoming expiries');
        table(
          doc,
          ['Branch', 'Registration', 'Expires'],
          facts.expiries.items.map((e) => [e.branchName, e.type, e.expiryDate]),
          [170, 225, 100],
        );
      }
    } else {
      const rank = (rows: typeof facts.topClients) =>
        rows.map((c) => [
          c.clientName,
          c.score === null ? '—' : `${c.score}%`,
          c.scoreChange === null ? '—' : String(c.scoreChange),
          String(c.missed),
        ]);
      heading(doc, 'Top clients');
      table(
        doc,
        ['Client', 'Score', 'Change', 'Missed'],
        rank(facts.topClients),
        [245, 80, 80, 90],
      );
      if (facts.bottomClients.length) {
        heading(doc, 'Clients needing attention');
        table(
          doc,
          ['Client', 'Score', 'Change', 'Missed'],
          rank(facts.bottomClients),
          [245, 80, 80, 90],
        );
      }
      heading(doc, 'CRM performance');
      table(
        doc,
        ['CRM', 'Clients', 'Score', 'Missed', 'Open corr.', 'SLA'],
        facts.crmPerformance.map((c) => [
          c.crmName,
          String(c.clients),
          c.score === null ? '—' : `${c.score}%`,
          String(c.missed),
          String(c.openCorrections),
          c.helpdeskSlaPercent === null ? '—' : `${c.helpdeskSlaPercent}%`,
        ]),
        [150, 55, 65, 65, 85, 75],
      );
    }
    doc.end();
  });
}
