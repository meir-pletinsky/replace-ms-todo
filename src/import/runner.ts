import { isApiError, isAuthError, DiscardedError, UnconfirmedCreateError } from '../api/errors';
import { isValidationError } from '../data/errors';
import type { TaskRepository } from '../data/repository';
import { compareByPosition } from '../domain/position';
import type { TaskRecord } from '../domain/types';
import {
  findDuplicates,
  type ImportPlan,
  type ListChoice,
  type PlannedList,
  type PlannedTask,
} from './plan';
import type { ReportEntry } from './report';

/** The slice of the repository the importer needs; all writes go through its queue and §6 rules. */
export type ImportTarget = Pick<
  TaskRepository,
  'createList' | 'createTask' | 'setCompleted' | 'getSnapshot' | 'subscribe'
>;

export interface ImportProgress {
  done: number;
  total: number;
  list?: string;
}

export interface RunOptions {
  signal?: AbortSignal;
  onProgress?: (progress: ImportProgress) => void;
  /** Skip top-level tasks (with their subtasks) that already exist in the chosen list. */
  skipDuplicates?: boolean;
  /** Give up after this many failures in a row. */
  maxConsecutiveFailures?: number;
}

export interface ImportOutcome {
  status: 'completed' | 'cancelled' | 'stopped';
  createdLists: number;
  createdTasks: number;
  /** Entries produced while running: skipped lists, duplicates and failures. */
  entries: ReportEntry[];
}

class StopRun extends Error {}

function describeFailure(error: unknown): string {
  if (isApiError(error)) return error.status ? `${error.kind} (${error.status})` : error.kind;
  if (isValidationError(error)) return `invalid: ${error.reason}`;
  return error instanceof Error ? error.name : 'error';
}

const sizeOf = (task: PlannedTask): number => 1 + task.children.length;

/** Last open top-level task: new tasks are appended after it so existing order is preserved. */
function lastOpenTopLevel(tasks: readonly TaskRecord[], listId: string): string | undefined {
  return tasks
    .filter((t) => t.listId === listId && !t.parent && t.status === 'needsAction' && !t.hidden)
    .sort(compareByPosition)
    .at(-1)?.id;
}

/**
 * Creates the planned lists and tasks sequentially (write concurrency 1). Order comes from the
 * `previous` chain; an ambiguous create is reconciled by the repository and never replayed.
 */
export async function runImport(
  repo: ImportTarget,
  plan: ImportPlan,
  choices: Readonly<Record<string, ListChoice>>,
  options: RunOptions = {},
): Promise<ImportOutcome> {
  const { signal, onProgress, skipDuplicates = false, maxConsecutiveFailures = 5 } = options;
  const entries: ReportEntry[] = [];
  const outcome: ImportOutcome = { status: 'completed', createdLists: 0, createdTasks: 0, entries };
  const chosen = plan.lists.filter((list) => (choices[list.sourceId]?.mode ?? 'skip') !== 'skip');
  for (const list of plan.lists) {
    if (!chosen.includes(list))
      entries.push({ kind: 'list_skipped', listId: list.sourceId, list: list.name });
  }
  const total = chosen.reduce(
    (sum, list) => sum + list.tasks.reduce((n, t) => n + sizeOf(t), 0),
    0,
  );
  let done = 0;
  let failures = 0;
  let currentList = '';

  const advance = (count: number) => {
    done += count;
    onProgress?.({ done, total, list: currentList });
  };
  const checkAbort = () => {
    if (signal?.aborted) throw new StopRun('cancelled');
  };
  /**
   * An authentication failure parks the write inside the repository until the user signs in
   * again, which would leave the import waiting indefinitely: stop the run instead.
   */
  const unlessParked = <T>(call: Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const stopIfParked = () => {
        if (!repo.getSnapshot().paused) return;
        unsubscribe();
        reject(new StopRun('stopped'));
      };
      const unsubscribe = repo.subscribe(stopIfParked);
      call.then(
        (value) => {
          unsubscribe();
          resolve(value);
        },
        (error: unknown) => {
          unsubscribe();
          reject(error);
        },
      );
      stopIfParked();
    });
  const fail = (error: unknown, entry: Omit<ReportEntry, 'detail'>): void => {
    if (error instanceof StopRun || isAuthError(error) || error instanceof DiscardedError)
      throw error instanceof StopRun ? error : new StopRun('stopped');
    failures += 1;
    const kind = error instanceof UnconfirmedCreateError ? 'task_unconfirmed' : entry.kind;
    entries.push({ ...entry, kind, detail: describeFailure(error) });
    if (failures >= maxConsecutiveFailures) throw new StopRun('stopped');
  };

  onProgress?.({ done, total });
  try {
    for (const list of chosen) {
      checkAbort();
      currentList = list.name;
      await importList(list, choices[list.sourceId] as Exclude<ListChoice, { mode: 'skip' }>);
    }
  } catch (error) {
    if (!(error instanceof StopRun)) throw error;
    outcome.status = error.message === 'cancelled' ? 'cancelled' : 'stopped';
  }
  return outcome;

  async function importList(
    list: PlannedList,
    choice: Exclude<ListChoice, { mode: 'skip' }>,
  ): Promise<void> {
    const base = { listId: list.sourceId, list: list.name };
    let listId: string;
    let previous: string | undefined;
    let duplicates = new Set<string>();
    if (choice.mode === 'new') {
      try {
        listId = (
          await unlessParked(repo.createList(choice.name, { imported: list.imported === true }))
        ).id;
        outcome.createdLists += 1;
      } catch (error) {
        fail(error, { ...base, kind: 'list_failed' });
        advance(list.tasks.reduce((n, t) => n + sizeOf(t), 0));
        return;
      }
    } else {
      listId = choice.listId;
      const { tasks } = repo.getSnapshot();
      previous = lastOpenTopLevel(tasks, listId);
      if (skipDuplicates) duplicates = findDuplicates(list, tasks, listId);
    }

    for (const task of list.tasks) {
      checkAbort();
      if (duplicates.has(task.sourceId)) {
        entries.push({ ...base, kind: 'duplicate_skipped', task: task.text });
        advance(sizeOf(task));
        continue;
      }
      const created = await createOne(listId, task, undefined, previous, base);
      if (created === undefined) {
        for (const child of task.children) {
          entries.push({
            ...base,
            kind: 'task_skipped',
            task: child.text,
            detail: 'parent failed',
          });
        }
        advance(task.children.length);
        continue;
      }
      previous = created;
      let childPrevious: string | undefined;
      for (const child of task.children) {
        checkAbort();
        childPrevious =
          (await createOne(listId, child, created, childPrevious, base)) ?? childPrevious;
      }
      if (task.completed) await complete(listId, created, task, base);
    }
  }

  async function createOne(
    listId: string,
    task: PlannedTask,
    parent: string | undefined,
    previous: string | undefined,
    base: { listId: string; list: string },
  ): Promise<string | undefined> {
    let record: TaskRecord;
    try {
      record = await unlessParked(
        repo.createTask(listId, {
          text: task.text,
          important: task.important,
          ...(task.notes === undefined ? {} : { notes: task.notes }),
          ...(task.due === undefined ? {} : { due: task.due }),
          ...(parent === undefined ? {} : { parent }),
          ...(previous === undefined ? {} : { previous }),
        }),
      );
    } catch (error) {
      if (error instanceof StopRun) {
        // The parked create is replayed once after the next sign-in, so its outcome is unknown.
        entries.push({
          ...base,
          kind: 'task_unconfirmed',
          task: task.text,
          detail: 'sign-in required',
        });
        throw error;
      }
      fail(error, { ...base, kind: 'task_failed', task: task.text });
      advance(1);
      return undefined;
    }
    failures = 0;
    outcome.createdTasks += 1;
    if (parent !== undefined && task.completed) await complete(listId, record.id, task, base);
    advance(1);
    return record.id;
  }

  async function complete(
    listId: string,
    taskId: string,
    task: PlannedTask,
    base: { listId: string; list: string },
  ): Promise<void> {
    try {
      await unlessParked(repo.setCompleted(listId, taskId, true));
    } catch (error) {
      fail(error, { ...base, kind: 'task_failed', task: task.text });
    }
  }
}
