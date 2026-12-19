import { describe, expect, it } from 'vitest';
import type { TaskList, TaskRecord } from '../domain/types';
import {
  countPlan,
  countTasks,
  defaultChoices,
  findDuplicates,
  findExistingLists,
  uniqueListName,
  type ImportPlan,
  type PlannedList,
  type PlannedTask,
} from './plan';

const task = (sourceId: string, text: string, extra: Partial<PlannedTask> = {}): PlannedTask => ({
  sourceId,
  text,
  important: false,
  completed: false,
  children: [],
  ...extra,
});

const list = (sourceId: string, name: string, tasks: PlannedTask[] = []): PlannedList => ({
  sourceId,
  name,
  tasks,
});

const existing = (...titles: string[]): TaskList[] =>
  titles.map((title, i) => ({ id: `E${i}`, title }));

describe('uniqueListName', () => {
  it('keeps free names and suffixes collisions case-insensitively', () => {
    expect(uniqueListName('Work', ['Home'])).toBe('Work');
    expect(uniqueListName(' work ', ['WORK'])).toBe('work (imported)');
    expect(uniqueListName('Work', ['Work', 'Work (imported)'])).toBe('Work (imported 2)');
    expect(uniqueListName('Work', ['Work', 'Work (imported)', 'Work (imported 2)'])).toBe(
      'Work (imported 3)',
    );
  });

  it('never exceeds the title limit and names blank lists', () => {
    const long = 'x'.repeat(1024);
    const name = uniqueListName(long, [long]);
    expect(name.length).toBeLessThanOrEqual(1024);
    expect(name.endsWith(' (imported)')).toBe(true);
    expect(uniqueListName('   ', [])).toBe('(untitled)');
  });
});

describe('findExistingLists', () => {
  const titles = (name: string, ...existingTitles: string[]) =>
    findExistingLists(name, existing(...existingTitles)).map((entry) => entry.title);

  it('finds the same name, ignoring case and spacing, and earlier "(imported)" copies', () => {
    expect(
      titles(
        ' Work ',
        'home',
        'WORK',
        'Work (imported)',
        'work (Imported 2)',
        'Work (imported 12)',
        'Work (imported x)',
        'Work (imported 2) extra',
        'Workshop',
      ),
    ).toEqual(['WORK', 'Work (imported)', 'work (Imported 2)', 'Work (imported 12)']);
    expect(titles('Work', 'Home', 'Errands')).toEqual([]);
  });

  it('matches names that were shortened to fit the title limit and blank names', () => {
    const long = 'x'.repeat(1024);
    const copy = uniqueListName(long, [long]);
    expect(titles(long, long, copy, 'other')).toEqual([long, copy]);
    expect(titles('  ', '(untitled)')).toEqual(['(untitled)']);
  });
});

describe('defaultChoices', () => {
  it('creates new lists, avoids collisions (also between imported lists) and skips flagged mail', () => {
    const plan: ImportPlan = {
      source: 'microsoft',
      report: [],
      lists: [
        list('a', 'Tasks'),
        list('b', 'Tasks'),
        { ...list('c', 'Flagged Emails'), skipByDefault: true },
        list('d', 'Home'),
      ],
    };
    expect(defaultChoices(plan, existing('Tasks'))).toEqual({
      a: { mode: 'new', name: 'Tasks (imported)' },
      b: { mode: 'new', name: 'Tasks (imported 2)' },
      c: { mode: 'skip' },
      d: { mode: 'new', name: 'Home' },
    });
  });
});

describe('counting', () => {
  const plan: ImportPlan = {
    source: 'file',
    report: [],
    lists: [
      list('a', 'A', [
        task('1', 'x', { children: [task('2', 'y'), task('3', 'z')] }),
        task('4', 'w'),
      ]),
      list('b', 'B'),
    ],
  };

  it('counts tasks and subtasks per list and overall', () => {
    expect(countTasks(plan.lists[0]!)).toEqual({ tasks: 2, subtasks: 2 });
    expect(countPlan(plan)).toEqual({ lists: 2, tasks: 4 });
  });
});

describe('findDuplicates', () => {
  const record = (over: Partial<TaskRecord>): TaskRecord => ({
    id: 'r',
    listId: 'L',
    title: 'Buy milk',
    status: 'needsAction',
    position: '1',
    ...over,
  });

  it('matches top-level tasks of the destination list by raw title and due date', () => {
    const planned = list('p', 'P', [
      task('1', 'Buy milk', { due: '2026-05-01' }),
      task('2', 'Buy milk'),
      task('3', 'Ship it', { important: true }),
      task('4', 'Sub'),
    ]);
    const duplicates = findDuplicates(
      planned,
      [
        record({ id: 'a', due: '2026-05-01T00:00:00.000Z' }),
        record({ id: 'b', title: '⭐ Ship it' }),
        record({ id: 'c', title: 'Sub', parent: 'a' }),
        record({ id: 'd', listId: 'other', title: 'Buy milk' }),
      ],
      'L',
    );
    expect([...duplicates].sort()).toEqual(['1', '3']);
  });
});
