import { describe, expect, it } from 'vitest';
import { csvCell, toCsv } from './csv';
import type { ImportPlan } from './plan';
import {
  buildImportReport,
  isFailure,
  reportToCsv,
  reportToJson,
  summarizeReport,
  type ImportReport,
} from './report';

describe('csv', () => {
  it('quotes cells with separators, quotes and line breaks', () => {
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('two\nlines')).toBe('"two\nlines"');
    expect(csvCell(null)).toBe('');
    expect(csvCell(undefined)).toBe('');
    expect(csvCell(7)).toBe('7');
  });

  it.each(['=1+1', '+SUM(A1)', '-2', '@cmd', '\tx', '\rx'])(
    'neutralises the spreadsheet formula %j',
    (value) => {
      expect(csvCell(value).replace(/^"/, '').startsWith("'")).toBe(true);
    },
  );

  it('writes a header and CRLF-terminated rows', () => {
    expect(
      toCsv(
        ['a', 'b'],
        [
          [1, 'x'],
          [2, null],
        ],
      ),
    ).toBe('a,b\r\n1,x\r\n2,\r\n');
  });
});

describe('report', () => {
  const report: ImportReport = {
    format: 'alttodo-import-report',
    version: 1,
    source: 'microsoft',
    generatedAt: '2026-01-01T00:00:00.000Z',
    created: { lists: 1, tasks: 2 },
    entries: [
      { kind: 'truncated_title', list: 'L', task: '=evil' },
      { kind: 'task_failed', list: 'L', task: 'B', detail: 'server (500)' },
      { kind: 'truncated_title', list: 'L', task: 'C' },
    ],
  };

  it('summarises and classifies entries', () => {
    const summary = summarizeReport(report.entries);
    expect(summary.get('truncated_title')).toBe(2);
    expect(summary.get('task_failed')).toBe(1);
    expect(report.entries.map(isFailure)).toEqual([false, true, false]);
  });

  it('serialises to JSON and CSV (with the formula guard)', () => {
    expect(JSON.parse(reportToJson(report))).toMatchObject({ created: { tasks: 2 } });
    const csv = reportToCsv(report);
    expect(csv.split('\r\n')[0]).toBe('kind,list,task,detail');
    expect(csv).toContain("truncated_title,L,'=evil,");
    expect(csv).toContain('task_failed,L,B,server (500)');
  });

  it('builds the final report from mapping notes of imported lists plus run entries', () => {
    const plan: ImportPlan = {
      source: 'file',
      lists: [],
      report: [
        { kind: 'field_dropped', detail: 'whole import' },
        { kind: 'truncated_title', listId: 'kept', list: 'Kept', task: 'A' },
        { kind: 'truncated_title', listId: 'dropped', list: 'Dropped', task: 'B' },
      ],
    };
    const built = buildImportReport(
      plan,
      new Set(['kept']),
      {
        createdLists: 1,
        createdTasks: 4,
        entries: [{ kind: 'task_failed', listId: 'kept', task: 'C' }],
      },
      new Date('2026-02-03T04:05:06.000Z'),
    );
    expect(built).toMatchObject({
      format: 'alttodo-import-report',
      version: 1,
      source: 'file',
      generatedAt: '2026-02-03T04:05:06.000Z',
      created: { lists: 1, tasks: 4 },
    });
    expect(built.entries.map((entry) => entry.task ?? entry.detail)).toEqual([
      'whole import',
      'A',
      'C',
    ]);
  });
});
