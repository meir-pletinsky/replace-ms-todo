import type { TaskList, TaskRecord } from '../domain/types';

let sequence = 0;

export function resetFactories(): void {
  sequence = 0;
}

export function pos(n: number): string {
  return String(n).padStart(20, '0');
}

export function makeTask(overrides: Partial<TaskRecord> = {}): TaskRecord {
  sequence += 1;
  return {
    id: `t${sequence}`,
    listId: 'L1',
    title: `Task ${sequence}`,
    status: 'needsAction',
    position: pos(sequence),
    ...overrides,
  };
}

export function makeList(overrides: Partial<TaskList> = {}): TaskList {
  sequence += 1;
  return { id: `L${sequence}`, title: `List ${sequence}`, ...overrides };
}
