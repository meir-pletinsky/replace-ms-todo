import { describe, expect, it } from 'vitest';
import { mapGraphToPlan } from './graphMapper';
import type { GraphListWithTasks, GraphTodoTask } from './graphTypes';

const plan = (
  tasks: GraphTodoTask[],
  list: GraphListWithTasks['list'] = { id: 'L', displayName: 'Groceries' },
) => mapGraphToPlan([{ list, tasks }]);
const only = (tasks: GraphTodoTask[]) => plan(tasks).lists[0]!.tasks[0]!;
const kinds = (tasks: GraphTodoTask[]) => plan(tasks).report.map((entry) => entry.kind);

describe('titles and importance', () => {
  it('prefixes high importance with the star and leaves other importances alone', () => {
    expect(only([{ id: '1', title: 'Pay rent', importance: 'high' }])).toMatchObject({
      text: 'Pay rent',
      important: true,
    });
    expect(only([{ id: '1', title: 'Pay rent', importance: 'low' }]).important).toBe(false);
    expect(only([{ id: '1', title: 'Pay rent' }]).important).toBe(false);
  });

  it('does not double a star that is already part of the title', () => {
    expect(only([{ id: '1', title: '⭐ Pay rent', importance: 'high' }])).toMatchObject({
      text: 'Pay rent',
      important: true,
    });
    expect(only([{ id: '1', title: '⭐ Pay rent' }])).toMatchObject({
      text: 'Pay rent',
      important: true,
    });
  });

  it('truncates at 1,024 units counting the prefix, without splitting a surrogate pair', () => {
    const title = `${'a'.repeat(1021)}😀tail`;
    const result = plan([{ id: '1', title, importance: 'high' }]);
    const mapped = result.lists[0]!.tasks[0]!;
    expect(mapped.text).toBe('a'.repeat(1021));
    expect(`⭐ ${mapped.text}`.length).toBe(1023);
    expect(result.report).toContainEqual(expect.objectContaining({ kind: 'truncated_title' }));
  });

  it('names empty titles and reports them', () => {
    const mapped = only([{ id: '1', title: '   ', importance: 'high' }]);
    expect(mapped).toMatchObject({ text: '(untitled)', important: false });
    expect(kinds([{ id: '1' }])).toContain('untitled');
  });
});

describe('notes', () => {
  it('keeps text bodies verbatim apart from line endings', () => {
    const body = { contentType: 'text', content: 'line 1\r\nline 2\r\n' };
    expect(only([{ id: '1', title: 't', body }]).notes).toBe('line 1\nline 2');
  });

  it('converts html bodies and reports lost formatting', () => {
    const body = { contentType: 'HTML', content: '<p>Hello</p><ul><li>one</li></ul>' };
    const result = plan([{ id: '1', title: 't', body }]);
    expect(result.lists[0]!.tasks[0]!.notes).toBe('Hello\n- one');
    expect(result.report.map((e) => e.kind)).toContain('formatting_lost');
  });

  it('omits empty bodies and truncates long ones with a report', () => {
    expect(
      only([{ id: '1', title: 't', body: { contentType: 'text', content: '' } }]).notes,
    ).toBeUndefined();
    const long = { contentType: 'text', content: 'n'.repeat(9000) };
    const result = plan([{ id: '1', title: 't', body: long }]);
    expect(result.lists[0]!.tasks[0]!.notes).toHaveLength(8192);
    expect(result.report.map((e) => e.kind)).toContain('truncated_notes');
  });
});

describe('status, due date and steps', () => {
  it('imports completed tasks as completed and reports the dropped completion time', () => {
    expect(only([{ id: '1', title: 't', status: 'completed' }]).completed).toBe(true);
    expect(kinds([{ id: '1', title: 't', status: 'completed' }])).toContain(
      'completed_date_dropped',
    );
  });

  it('maps other statuses to open and reports everything but notStarted', () => {
    expect(kinds([{ id: '1', title: 't', status: 'notStarted' }])).not.toContain('status_changed');
    const result = plan([{ id: '1', title: 't', status: 'inProgress' }]);
    expect(result.lists[0]!.tasks[0]!.completed).toBe(false);
    expect(result.report).toContainEqual(
      expect.objectContaining({ kind: 'status_changed', detail: 'inProgress' }),
    );
  });

  it('takes the stated calendar date without zone conversion', () => {
    for (const timeZone of ['UTC', 'Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
      const due = { dateTime: '2026-03-05T00:00:00.0000000', timeZone };
      const result = plan([{ id: '1', title: 't', dueDateTime: due }]);
      expect(result.lists[0]!.tasks[0]!.due).toBe('2026-03-05');
      expect(result.report.map((e) => e.kind)).not.toContain('time_lost');
    }
  });

  it('reports a lost time of day and drops invalid dates', () => {
    const timed = plan([
      { id: '1', title: 't', dueDateTime: { dateTime: '2026-03-05T17:30:00.0000000' } },
    ]);
    expect(timed.lists[0]!.tasks[0]!.due).toBe('2026-03-05');
    expect(timed.report.map((e) => e.kind)).toContain('time_lost');
    const bad = plan([{ id: '1', title: 't', dueDateTime: { dateTime: '2026-02-31T00:00:00' } }]);
    expect(bad.lists[0]!.tasks[0]!.due).toBeUndefined();
    expect(bad.report.map((e) => e.kind)).toContain('invalid_due');
  });

  it('turns steps into ordered subtasks', () => {
    const mapped = only([
      {
        id: '1',
        title: 'parent',
        checklistItems: [
          { id: 'a', displayName: 'first', isChecked: false },
          { id: 'b', displayName: 'second', isChecked: true },
          { displayName: '' },
        ],
      },
    ]);
    expect(mapped.children.map((c) => [c.text, c.completed])).toEqual([
      ['first', false],
      ['second', true],
      ['(untitled)', false],
    ]);
  });
});

describe('dropped fields and lists', () => {
  it('reports every unsupported field once per task, and createdDateTime once overall', () => {
    const result = plan([
      {
        id: '1',
        title: 't',
        isReminderOn: true,
        recurrence: { pattern: {} },
        categories: ['Blue'],
        hasAttachments: true,
        linkedResources: [{}],
        createdDateTime: '2026-01-01T00:00:00Z',
      },
      { id: '2', title: 'u', reminderDateTime: { dateTime: '2026-01-01T00:00:00' } },
    ]);
    const dropped = result.report.filter((e) => e.kind === 'field_dropped');
    expect(dropped.map((e) => e.detail)).toEqual([
      'reminder',
      'recurrence',
      'categories',
      'attachments',
      'linkedResources',
      'reminder',
      'createdDateTime',
    ]);
  });

  it('does not report empty or false values', () => {
    const result = plan([
      { id: '1', title: 't', categories: [], hasAttachments: false, linkedResources: [] },
    ]);
    expect(result.report.filter((e) => e.kind === 'field_dropped')).toHaveLength(1);
    expect(mapGraphToPlan([{ list: { id: 'L', displayName: 'Empty' }, tasks: [] }]).report).toEqual(
      [],
    );
  });

  it('skips flagged-email lists by default and names or truncates odd list names', () => {
    const result = mapGraphToPlan([
      {
        list: { id: 'f', displayName: 'Flagged Emails', wellknownListName: 'flaggedEmails' },
        tasks: [],
      },
      { list: { id: 'n' }, tasks: [] },
      { list: { id: 'l', displayName: 'x'.repeat(1100) }, tasks: [] },
    ]);
    expect(result.source).toBe('microsoft');
    expect(result.lists[0]!.skipByDefault).toBe(true);
    expect(result.lists[1]!.skipByDefault).toBeUndefined();
    expect(result.lists[1]!.name).toBe('(untitled)');
    expect(result.lists[2]!.name).toHaveLength(1024);
    expect(result.report.map((e) => e.kind)).toEqual(['untitled', 'truncated_title']);
  });

  it('keeps the entries about lists that could not be read, ahead of the mapping notes', () => {
    const unreadable = [{ kind: 'list_unreadable' as const, list: 'Shared', detail: 'forbidden' }];
    const result = mapGraphToPlan([{ list: { id: 'n' }, tasks: [] }], unreadable);
    expect(result.report.map((e) => e.kind)).toEqual(['list_unreadable', 'untitled']);
  });
});
