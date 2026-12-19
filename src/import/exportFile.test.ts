import { describe, expect, it } from 'vitest';
import type { ListView, TaskRecord } from '../domain/types';
import {
  buildExport,
  exportToCsv,
  exportToJson,
  ImportFileError,
  MAX_IMPORT_FILE_CHARS,
  parseExportFile,
  type ExportFile,
} from './exportFile';

const lists: ListView[] = [
  { id: 'L1', title: 'Home', imported: false },
  { id: 'L2', title: 'Empty', imported: true },
];
const task = (over: Partial<TaskRecord> & { id: string }): TaskRecord => ({
  listId: 'L1',
  title: over.id,
  status: 'needsAction',
  position: '0',
  ...over,
});
const tasks: TaskRecord[] = [
  task({ id: 'b', title: '⭐ Second', position: '2', due: '2026-04-01T00:00:00.000Z', notes: 'n' }),
  task({ id: 'a', title: 'First', position: '1', deadline: '2026-05-06T00:00:00.000Z' }),
  task({ id: 'a2', title: 'Child 2', position: '2', parent: 'a', status: 'completed' }),
  task({ id: 'a1', title: 'Child 1', position: '1', parent: 'a' }),
];

describe('buildExport', () => {
  const file = buildExport({ lists, tasks }, new Date('2026-06-01T10:00:00Z'));

  it('writes the documented header and sibling order with parents before children', () => {
    expect(file).toMatchObject({
      format: 'alttodo-export',
      version: 1,
      exportedAt: '2026-06-01T10:00:00.000Z',
    });
    expect(file.lists[0]!.tasks.map((t) => [t.id, t.parent, t.order])).toEqual([
      ['a', null, 0],
      ['a1', 'a', 0],
      ['a2', 'a', 1],
      ['b', null, 1],
    ]);
    expect(file.lists[1]!.tasks).toEqual([]);
  });

  it('exports raw titles, calendar dates and informational deadlines', () => {
    const b = file.lists[0]!.tasks.find((t) => t.id === 'b')!;
    expect(b).toMatchObject({ title: '⭐ Second', due: '2026-04-01', notes: 'n', deadline: null });
    expect(file.lists[0]!.tasks[0]!.deadline).toBe('2026-05-06');
    expect(file.lists[0]!.tasks[0]!.due).toBeNull();
  });

  it('defaults the timestamp to now', () => {
    expect(Date.parse(buildExport({ lists: [], tasks: [] }).exportedAt)).not.toBeNaN();
  });

  it('serialises to JSON and to a spreadsheet-safe CSV', () => {
    expect(JSON.parse(exportToJson(file))).toEqual(file);
    const csv = exportToCsv(
      buildExport({ lists, tasks: [task({ id: 'x', title: '=HYPERLINK("x")', notes: 'a,b' })] }),
    );
    const [header, row] = csv.split('\r\n');
    expect(header).toBe(
      'list_id,list_title,task_id,parent_id,order,status,title,due,deadline,notes',
    );
    expect(row).toContain(`"'=HYPERLINK(""x"")"`);
    expect(row).toContain('"a,b"');
  });
});

describe('parseExportFile', () => {
  it('round-trips an export into an equivalent plan', () => {
    const plan = parseExportFile(exportToJson(buildExport({ lists, tasks })));
    expect(plan.source).toBe('file');
    expect(plan.report).toEqual([]);
    const home = plan.lists[0]!;
    expect(home).toMatchObject({ sourceId: 'L1', name: 'Home' });
    expect(home.tasks.map((t) => [t.text, t.important, t.due ?? null, t.notes ?? null])).toEqual([
      ['First', false, null, null],
      ['Second', true, '2026-04-01', 'n'],
    ]);
    expect(home.tasks[0]!.children.map((c) => [c.text, c.completed])).toEqual([
      ['Child 1', false],
      ['Child 2', true],
    ]);
    expect(plan.lists[1]!.tasks).toEqual([]);
  });

  it('round-trips the imported-from-Microsoft flag without ever exporting the marker in a title', () => {
    const file = buildExport({ lists, tasks });
    expect(file.lists.map((l) => [l.title, l.importedFromMicrosoft])).toEqual([
      ['Home', false],
      ['Empty', true],
    ]);
    const plan = parseExportFile(exportToJson(file));
    expect(plan.lists.map((l) => [l.name, l.imported === true])).toEqual([
      ['Home', false],
      ['Empty', true],
    ]);
  });

  it('reads files without the flag as unmarked and a title that still carries the marker as imported', () => {
    const plan = parseExportFile(
      JSON.stringify({
        format: 'alttodo-export',
        version: 1,
        lists: [
          { id: 'a', title: 'Old', tasks: [] },
          { id: 'b', title: '🔄 Marked', tasks: [] },
          { id: 'c', title: '🔄 🔄 Twice', importedFromMicrosoft: false, tasks: [] },
        ],
      }),
    );
    expect(plan.lists.map((l) => [l.name, l.imported === true])).toEqual([
      ['Old', false],
      ['Marked', true],
      ['Twice', true],
    ]);
  });

  const wrap = (listTasks: unknown[], extra: Record<string, unknown> = {}) =>
    JSON.stringify({
      format: 'alttodo-export',
      version: 1,
      lists: [{ id: 'L', title: 'List', tasks: listTasks, ...extra }],
    });
  const t = (id: string, parent: string | null = null, extra: Record<string, unknown> = {}) => ({
    id,
    parent,
    title: id,
    status: 'needsAction',
    ...extra,
  });

  it.each([
    ['not json', 'nope', 'not_json'],
    ['array', '[]', 'wrong_format'],
    ['wrong format', '{"format":"other","version":1,"lists":[]}', 'wrong_format'],
    ['wrong version', '{"format":"alttodo-export","version":2,"lists":[]}', 'unsupported_version'],
    ['no lists', '{"format":"alttodo-export","version":1}', 'invalid'],
    ['bad list', '{"format":"alttodo-export","version":1,"lists":[1]}', 'invalid'],
    ['bad tasks', '{"format":"alttodo-export","version":1,"lists":[{"tasks":1}]}', 'invalid'],
    ['bad task', wrap([5]), 'invalid'],
    ['task without id', wrap([{ title: 'x' }]), 'invalid'],
    ['task without title', wrap([{ id: 'x' }]), 'invalid'],
  ])('rejects %s', (_name, text, problem) => {
    expect(() => parseExportFile(text)).toThrow(ImportFileError);
    try {
      parseExportFile(text);
    } catch (error) {
      expect((error as ImportFileError).problem).toBe(problem);
    }
  });

  it('enforces size and count limits', () => {
    expect(() => parseExportFile(' '.repeat(MAX_IMPORT_FILE_CHARS + 1))).toThrow(/too_large/);
    const many = Array.from({ length: 2001 }, (_, i) => ({ id: `l${i}`, title: 'x', tasks: [] }));
    const lists2001 = JSON.stringify({ format: 'alttodo-export', version: 1, lists: many });
    expect(() => parseExportFile(lists2001)).toThrow(/too_many/);
    const tasks10001 = Array.from({ length: 10_001 }, (_, i) => t(`t${i}`));
    expect(() => parseExportFile(wrap(tasks10001))).toThrow(/too_many/);
  });

  it('flattens deeper nesting, repairs missing parents and cycles, and reports each', () => {
    const plan = parseExportFile(
      wrap([
        t('a'),
        t('b', 'a'),
        t('c', 'b'),
        t('orphan', 'ghost'),
        t('x', 'y'),
        t('y', 'x'),
        t('a', null),
      ]),
    );
    const top = plan.lists[0]!.tasks;
    expect(top.map((x) => x.text)).toEqual(['a', 'orphan', 'x', 'y']);
    expect(top[0]!.children.map((x) => x.text)).toEqual(['b', 'c']);
    const reported = plan.report.map((e) => `${e.kind}:${e.task}`);
    expect(reported).toEqual(
      expect.arrayContaining([
        'nested_flattened:c',
        'missing_parent:orphan',
        'missing_parent:x',
        'missing_parent:y',
        'task_skipped:a',
      ]),
    );
  });

  it('orders by the exported order field, then file order, and caps subtasks', () => {
    const plan = parseExportFile(
      wrap([
        t('second', null, { order: 2 }),
        t('first', null, { order: 1 }),
        t('tied', null, { order: 1 }),
      ]),
    );
    expect(plan.lists[0]!.tasks.map((x) => x.text)).toEqual(['first', 'tied', 'second']);
    const kids = Array.from({ length: 2002 }, (_, i) => t(`k${i}`, 'p'));
    const capped = parseExportFile(wrap([t('p'), ...kids]));
    expect(capped.lists[0]!.tasks[0]!.children).toHaveLength(2000);
    expect(capped.report.filter((e) => e.kind === 'task_skipped')).toHaveLength(2);
  });

  it('cleans up titles, notes, dates and list names while reporting problems', () => {
    const long = 'z'.repeat(1030);
    const plan = parseExportFile(
      wrap(
        [
          t('1', null, { title: '   ' }),
          t('2', null, { title: '⭐ ' }),
          t('3', null, { title: `⭐ ${long}` }),
          t('4', null, { notes: 'n'.repeat(9000), due: '2026-13-40' }),
          t('5', null, { due: '2026-07-08T00:00:00.000Z', status: 'completed', parent: '' }),
          t('6', null, { due: 5, notes: 7, status: 'weird', order: 'x' }),
        ],
        { title: '  ' },
      ),
    );
    const [one, two, three, four, five, six] = plan.lists[0]!.tasks;
    expect(plan.lists[0]!.name).toBe('(untitled)');
    expect(one).toMatchObject({ text: '(untitled)', important: false });
    expect(two).toMatchObject({ text: '(untitled)', important: false });
    expect(three!.text).toHaveLength(1022);
    expect(three!.important).toBe(true);
    expect(four!.notes).toHaveLength(8192);
    expect(four!.due).toBeUndefined();
    expect(five).toMatchObject({ completed: true, due: '2026-07-08' });
    expect(six).toMatchObject({ completed: false });
    expect(six!.due).toBeUndefined();
    expect(plan.report.map((e) => e.kind)).toEqual(
      expect.arrayContaining(['untitled', 'truncated_title', 'truncated_notes', 'invalid_due']),
    );
  });

  it('truncates over-long list names and names lists without an id', () => {
    const plan = parseExportFile(
      JSON.stringify({
        format: 'alttodo-export',
        version: 1,
        lists: [
          { title: 'L'.repeat(1100), tasks: [] },
          { id: 7, tasks: [] },
        ],
      } satisfies Partial<ExportFile> | object),
    );
    expect(plan.lists[0]).toMatchObject({ sourceId: 'list-0' });
    expect(plan.lists[0]!.name).toHaveLength(1021);
    expect(plan.lists[1]).toMatchObject({ sourceId: 'list-1', name: '(untitled)' });
  });
});
