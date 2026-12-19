import {
  CreateNotAppliedError,
  DiscardedError,
  UnconfirmedCreateError,
  isApiError,
  isNotFound,
} from '../api/errors';
import type { NewTaskBody, TaskPatch, TasksApi } from '../api/tasksClient';
import { dueFromYmd, isValidYmd } from '../domain/dates';
import type { MoveTarget } from '../domain/moveRules';
import {
  computeStarredTitle,
  encodeTitle,
  isImportantTitle,
  normalizeUserText,
  validateNotes,
  validateRawTitle,
  validateTitleText,
} from '../domain/title';
import {
  decodeListTitle,
  encodeListTitle,
  isImportedListTitle,
  sanitizeListName,
  toListView,
  validateListName,
} from '../domain/listMarker';
import { taskKey, type ListView, type Task, type TaskList, type TaskRecord } from '../domain/types';
import { ValidationError } from './errors';
import type { MutationQueue } from './mutationQueue';

export type ListStatus = 'loading' | 'loaded' | 'failed';
export type SyncState = 'idle' | 'updating' | 'error';

/** Immutable view of the in-memory data, suitable for `useSyncExternalStore`. */
export interface RepoSnapshot {
  /** Lists with the imported marker already removed from `title` and exposed as `imported`. */
  readonly lists: readonly ListView[];
  readonly tasks: readonly TaskRecord[];
  /** Per-list load state; a failed list is flagged, never presented as empty (spec §6). */
  readonly listStatus: Readonly<Record<string, ListStatus>>;
  /** The list of lists has been fetched at least once. */
  readonly loaded: boolean;
  /** Every page of every list is loaded; search and counts are only complete then. */
  readonly complete: boolean;
  readonly sync: SyncState;
  readonly lastRefreshed: number | null;
  readonly pending: number;
  readonly paused: boolean;
  readonly error: unknown;
}

export interface RefreshResult {
  ok: boolean;
  discarded?: boolean;
  failedLists: string[];
  error?: unknown;
}

export interface NewTaskInput {
  /** Task text without the star prefix. */
  text: string;
  important?: boolean;
  notes?: string;
  /** `YYYY-MM-DD` calendar date. */
  due?: string | null;
  parent?: string;
  previous?: string;
}

type Journal = Map<string, 'put' | 'del'>;
type Field = 'title' | 'notes' | 'status' | 'completed' | 'due';
type Changes = Partial<Record<Field, string | undefined>>;
type Failure = { source: 'refresh' | 'mutation'; error: unknown };

const listKey = (listId: string) => `list:${listId}`;
const DISCARDED: RefreshResult = { ok: false, discarded: true, failedLists: [] };

function applyChanges(record: TaskRecord, changes: Changes): TaskRecord {
  const next: Record<string, unknown> = { ...record };
  for (const [field, value] of Object.entries(changes)) {
    if (value === undefined) Reflect.deleteProperty(next, field);
    else next[field] = value;
  }
  return next as unknown as TaskRecord;
}

/**
 * In-memory cache of Google Tasks data plus every write path (spec §5, §6). Nothing is persisted.
 * Reads are atomic (a full refresh swaps the whole snapshot); writes are serialised per list by
 * the mutation queue, and a refresh never overwrites a change made while it was in flight.
 */
export class TaskRepository {
  private lists: TaskList[] = [];
  private cache = new Map<string, Map<string, TaskRecord>>();
  private statuses = new Map<string, ListStatus>();
  private loaded = false;
  private lastRefreshed: number | null = null;
  private failure: Failure | null = null;

  private gen = 0;
  private abort = new AbortController();
  private refreshing = new Set<symbol>();
  private inflightAll: Promise<RefreshResult> | null = null;
  private readonly journals = new Set<Journal>();
  private readonly fetchSeq = new Map<string, number>();

  private snapshot: RepoSnapshot | null = null;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly api: TasksApi,
    private readonly queue: MutationQueue,
    private readonly now: () => number = Date.now,
  ) {
    queue.subscribe(() => this.commit());
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): RepoSnapshot => {
    this.snapshot ??= this.buildSnapshot();
    return this.snapshot;
  };

  getTask(listId: string, taskId: string): TaskRecord | undefined {
    return this.cache.get(listId)?.get(taskId);
  }

  /** Forget everything (sign-out or account switch) and discard queued work. */
  purge(): void {
    this.gen += 1;
    this.abort.abort();
    this.abort = new AbortController();
    this.lists = [];
    this.cache = new Map();
    this.statuses = new Map();
    this.loaded = false;
    this.lastRefreshed = null;
    this.failure = null;
    this.refreshing.clear();
    this.inflightAll = null;
    this.journals.clear();
    this.fetchSeq.clear();
    this.queue.purge();
    this.commit();
  }

  // ---- reads -------------------------------------------------------------------------------

  /** Fetches every list and every page, then swaps the snapshot in one step. Single-flight. */
  refreshAll(): Promise<RefreshResult> {
    if (this.inflightAll) return this.inflightAll;
    const run = this.runRefreshAll().finally(() => {
      if (this.inflightAll === run) this.inflightAll = null;
    });
    this.inflightAll = run;
    return run;
  }

  /** Reloads one list (for example after a failure, or after a move). */
  async refreshList(listId: string): Promise<RefreshResult> {
    const gen = this.gen;
    const token = Symbol('refresh');
    const journal = this.openJournal();
    const seq = this.nextSeq(listId);
    this.refreshing.add(token);
    this.commit();
    try {
      const tasks = await this.api.listTasks(listId, this.abort.signal);
      if (gen !== this.gen) return DISCARDED;
      if (this.fetchSeq.get(listId) === seq) {
        this.cache.set(listId, this.mergeFetched(listId, tasks, journal));
        this.statuses.set(listId, 'loaded');
        this.lastRefreshed = this.now();
        if (![...this.statuses.values()].includes('failed')) this.failure = null;
      }
      return { ok: true, failedLists: [] };
    } catch (error) {
      if (gen !== this.gen) return DISCARDED;
      if (isNotFound(error)) {
        this.dropList(listId);
        return { ok: true, failedLists: [] };
      }
      this.statuses.set(listId, 'failed');
      this.failure = { source: 'refresh', error };
      return { ok: false, failedLists: [listId], error };
    } finally {
      this.journals.delete(journal);
      this.refreshing.delete(token);
      this.commit();
    }
  }

  private async runRefreshAll(): Promise<RefreshResult> {
    const gen = this.gen;
    const token = Symbol('refresh');
    const journal = this.openJournal();
    this.refreshing.add(token);
    this.commit();
    try {
      const signal = this.abort.signal;
      let lists: TaskList[];
      try {
        lists = await this.api.listTaskLists(signal);
      } catch (error) {
        if (gen !== this.gen) return DISCARDED;
        this.failure = { source: 'refresh', error };
        return { ok: false, failedLists: [], error };
      }
      if (gen !== this.gen) return DISCARDED;

      const seqs = new Map(lists.map((list) => [list.id, this.nextSeq(list.id)]));
      const outcomes = await Promise.all(
        lists.map(async (list) => {
          try {
            return { list, tasks: await this.api.listTasks(list.id, signal) };
          } catch (error) {
            return { list, error, tasks: undefined };
          }
        }),
      );
      if (gen !== this.gen) return DISCARDED;

      const nextCache = new Map<string, Map<string, TaskRecord>>();
      const nextStatus = new Map<string, ListStatus>();
      const nextLists: TaskList[] = [];
      const failed: string[] = [];
      let firstError: unknown;
      for (const outcome of outcomes) {
        const id = outcome.list.id;
        if (journal.get(listKey(id)) === 'del') continue;
        nextLists.push(outcome.list);
        const existing = this.cachedTasks(id);
        if (this.fetchSeq.get(id) !== seqs.get(id)) {
          nextCache.set(id, existing);
          nextStatus.set(id, this.statusOf(id));
        } else if (outcome.tasks) {
          nextCache.set(id, this.mergeFetched(id, outcome.tasks, journal));
          nextStatus.set(id, 'loaded');
        } else {
          failed.push(id);
          firstError ??= outcome.error;
          nextCache.set(id, existing);
          nextStatus.set(id, 'failed');
        }
      }
      for (const list of this.lists) {
        const created = journal.get(listKey(list.id)) === 'put';
        if (created && !nextLists.some((other) => other.id === list.id)) {
          nextLists.push(list);
          nextCache.set(list.id, this.cachedTasks(list.id));
          nextStatus.set(list.id, 'loaded');
        }
      }

      this.lists = nextLists;
      this.cache = nextCache;
      this.statuses = nextStatus;
      this.loaded = true;
      this.lastRefreshed = this.now();
      this.failure = failed.length > 0 ? { source: 'refresh', error: firstError } : null;
      return { ok: failed.length === 0, failedLists: failed, error: firstError };
    } finally {
      this.journals.delete(journal);
      this.refreshing.delete(token);
      this.commit();
    }
  }

  private mergeFetched(listId: string, fetched: Task[], journal: Journal): Map<string, TaskRecord> {
    const local = this.cache.get(listId);
    const out = new Map<string, TaskRecord>();
    for (const task of fetched) {
      const kind = journal.get(taskKey(listId, task.id));
      if (kind === 'del') continue;
      const mine = local?.get(task.id);
      out.set(task.id, kind === 'put' && mine ? mine : { ...task, listId });
    }
    for (const [id, record] of local ?? []) {
      if (!out.has(id) && journal.get(taskKey(listId, id)) === 'put') out.set(id, record);
    }
    return out;
  }

  private openJournal(): Journal {
    const journal: Journal = new Map();
    this.journals.add(journal);
    return journal;
  }

  private nextSeq(listId: string): number {
    const seq = (this.fetchSeq.get(listId) ?? 0) + 1;
    this.fetchSeq.set(listId, seq);
    return seq;
  }

  // ---- lists -------------------------------------------------------------------------------

  async createList(rawName: string, options: { imported?: boolean } = {}): Promise<ListView> {
    const imported = options.imported === true;
    const title = encodeListTitle(this.validListName(rawName, imported), imported);
    return this.run(['lists'], async (gen) => {
      const known = new Set(this.lists.map((list) => list.id));
      let created: TaskList;
      try {
        created = await this.api.createTaskList(title);
      } catch (error) {
        if (!isApiError(error) || !error.ambiguous) throw error;
        let fresh: TaskList[];
        try {
          fresh = await this.api.listTaskLists();
        } catch (inner) {
          throw new UnconfirmedCreateError(inner);
        }
        this.assertGen(gen);
        const found = fresh.find((list) => !known.has(list.id) && list.title === title);
        if (!found) throw new CreateNotAppliedError(error);
        created = found;
      }
      this.assertGen(gen);
      this.putList(created);
      this.cache.set(created.id, new Map());
      this.statuses.set(created.id, 'loaded');
      return toListView(created);
    });
  }

  /** Renames a list; an "imported" marker already on the list is kept, never shown or edited. */
  async renameList(listId: string, rawName: string): Promise<void> {
    this.validListName(rawName, this.isImported(listId));
    await this.run(
      [listId],
      async (gen) => {
        const imported = this.isImported(listId);
        const title = encodeListTitle(this.validListName(rawName, imported), imported);
        const updated = await this.api.renameTaskList(listId, title);
        this.assertGen(gen);
        this.putList(updated);
      },
      () => this.dropList(listId),
    );
  }

  /** Adds or removes the "imported from Microsoft To Do" marker, server first like a rename. */
  async setListImported(listId: string, imported: boolean): Promise<void> {
    await this.run(
      [listId],
      async (gen) => {
        const current = this.lists.find((list) => list.id === listId);
        if (!current) throw new ValidationError('missing');
        const { name } = decodeListTitle(current.title);
        const title = encodeListTitle(this.validListName(name, imported), imported);
        if (title === current.title) return;
        const updated = await this.api.renameTaskList(listId, title);
        this.assertGen(gen);
        this.putList(updated);
      },
      () => this.dropList(listId),
    );
  }

  async deleteList(listId: string): Promise<void> {
    await this.run([listId], async (gen) => {
      try {
        await this.api.deleteTaskList(listId);
      } catch (error) {
        if (!isNotFound(error)) throw error;
      }
      this.assertGen(gen);
      this.dropList(listId);
    });
  }

  private isImported(listId: string): boolean {
    const current = this.lists.find((list) => list.id === listId);
    return current !== undefined && isImportedListTitle(current.title);
  }

  /** The cleaned list name; the stored title is the name plus the marker, if any. */
  private validListName(raw: string, imported: boolean): string {
    const name = sanitizeListName(raw);
    const problem = validateListName(name, imported);
    if (problem) throw new ValidationError(problem);
    return name;
  }

  private putList(list: TaskList): void {
    const index = this.lists.findIndex((other) => other.id === list.id);
    this.lists =
      index < 0
        ? [...this.lists, list]
        : this.lists.map((other, i) => (i === index ? list : other));
    this.journals.forEach((journal) => journal.set(listKey(list.id), 'put'));
  }

  private dropList(listId: string): void {
    this.lists = this.lists.filter((list) => list.id !== listId);
    for (const id of this.cache.get(listId)?.keys() ?? []) {
      this.journals.forEach((journal) => journal.set(taskKey(listId, id), 'del'));
    }
    this.cache.delete(listId);
    this.statuses.delete(listId);
    this.journals.forEach((journal) => journal.set(listKey(listId), 'del'));
  }

  // ---- tasks -------------------------------------------------------------------------------

  async createTask(listId: string, input: NewTaskInput): Promise<TaskRecord> {
    const text = normalizeUserText(input.text);
    const important = input.important ?? false;
    const problem = validateTitleText(text, important);
    if (problem) throw new ValidationError(problem);
    const notes = input.notes === undefined ? '' : input.notes.trim();
    if (notes && validateNotes(notes)) throw new ValidationError('too_long');
    if (input.due != null && !isValidYmd(input.due)) throw new ValidationError('invalid_date');
    if (input.parent) {
      const parent = this.getTask(listId, input.parent);
      if (!parent || parent.parent) throw new ValidationError('invalid_parent');
    }

    const body: NewTaskBody = { title: encodeTitle(text, important), status: 'needsAction' };
    if (notes) body.notes = notes;
    if (input.due) body.due = dueFromYmd(input.due);
    const placement = { parent: input.parent, previous: input.previous };

    return this.run([listId], async (gen) => {
      const created = await this.insertReconciled(listId, body, placement, gen);
      this.assertGen(gen);
      const record: TaskRecord = { ...created, listId };
      this.putTask(record);
      return record;
    });
  }

  /**
   * Inserts a task. If the outcome is ambiguous (timeout, network or 5xx on a POST) the request
   * is never repeated: the list is reloaded and searched for the likely created item (spec §6).
   */
  private async insertReconciled(
    listId: string,
    body: NewTaskBody,
    placement: { parent: string | undefined; previous: string | undefined },
    gen: number,
  ): Promise<Task> {
    const known = new Set(this.cache.get(listId)?.keys());
    try {
      return await this.api.insertTask(listId, body, placement);
    } catch (error) {
      if (!isApiError(error) || !error.ambiguous) throw error;
      let fresh: Task[];
      try {
        fresh = await this.api.listTasks(listId);
      } catch (inner) {
        throw new UnconfirmedCreateError(inner);
      }
      this.assertGen(gen);
      this.cache.set(listId, this.mergeFetched(listId, fresh, new Map()));
      this.statuses.set(listId, 'loaded');
      const found = fresh.find(
        (task) =>
          !known.has(task.id) &&
          task.title === body.title &&
          (task.parent ?? undefined) === (placement.parent ?? undefined),
      );
      if (!found) throw new CreateNotAppliedError(error);
      return found;
    }
  }

  async renameTask(listId: string, taskId: string, rawText: string): Promise<void> {
    const text = normalizeUserText(rawText);
    const before = this.requireTask(listId, taskId);
    const problem = validateTitleText(text, isImportantTitle(before.title));
    if (problem) throw new ValidationError(problem);
    const optimistic = encodeTitle(text, isImportantTitle(before.title));
    await this.mutateTask(listId, taskId, { title: optimistic }, async () => {
      const fresh = await this.api.getTask(listId, taskId);
      const title = encodeTitle(text, isImportantTitle(fresh.title));
      if (validateRawTitle(title)) throw new ValidationError('too_long');
      if (title === fresh.title) return fresh;
      return this.api.patchTask(listId, taskId, { title });
    });
  }

  /** Stars or unstars after re-reading the title, so a native edit is never clobbered (spec §6). */
  async setStar(listId: string, taskId: string, important: boolean): Promise<void> {
    const before = this.requireTask(listId, taskId);
    const local = computeStarredTitle(before.title, important);
    if (!local.ok) throw new ValidationError(local.reason === 'empty_text' ? 'empty' : 'too_long');
    await this.mutateTask(listId, taskId, { title: local.title }, async () => {
      const fresh = await this.api.getTask(listId, taskId);
      const result = computeStarredTitle(fresh.title, important);
      if (!result.ok)
        throw new ValidationError(result.reason === 'empty_text' ? 'empty' : 'too_long');
      if (result.title === fresh.title) return fresh;
      return this.api.patchTask(listId, taskId, { title: result.title });
    });
  }

  async setCompleted(listId: string, taskId: string, completed: boolean): Promise<void> {
    this.requireTask(listId, taskId);
    const changes: Changes = completed
      ? { status: 'completed', completed: new Date(this.now()).toISOString() }
      : { status: 'needsAction', completed: undefined };
    const patch: TaskPatch = completed
      ? { status: 'completed' }
      : { status: 'needsAction', completed: null };
    await this.mutateTask(listId, taskId, changes, () => this.api.patchTask(listId, taskId, patch));
  }

  async setNotes(listId: string, taskId: string, rawNotes: string): Promise<void> {
    this.requireTask(listId, taskId);
    if (validateNotes(rawNotes)) throw new ValidationError('too_long');
    const empty = rawNotes.trim().length === 0;
    const notes = empty ? undefined : rawNotes;
    await this.mutateTask(listId, taskId, { notes }, () =>
      this.api.patchTask(listId, taskId, { notes: notes ?? null }),
    );
  }

  /** `ymd` is a calendar date (`YYYY-MM-DD`) or null to clear the due date. */
  async setDue(listId: string, taskId: string, ymd: string | null): Promise<void> {
    this.requireTask(listId, taskId);
    if (ymd !== null && !isValidYmd(ymd)) throw new ValidationError('invalid_date');
    const due = ymd === null ? undefined : dueFromYmd(ymd);
    await this.mutateTask(listId, taskId, { due }, () =>
      this.api.patchTask(listId, taskId, { due: due ?? null }),
    );
  }

  async deleteTask(listId: string, taskId: string): Promise<void> {
    const record = this.requireTask(listId, taskId);
    const hadChildren = [...this.cachedTasks(listId).values()].some(
      (task) => task.parent === record.id,
    );
    await this.run([listId], async (gen) => {
      try {
        await this.api.deleteTask(listId, taskId);
      } catch (error) {
        if (!isNotFound(error)) throw error;
      }
      this.assertGen(gen);
      this.removeTask(listId, taskId);
      if (hadChildren) await this.reloadAfterWrite(listId, gen);
    });
  }

  /** Server first: reordering is not optimistic, the list is re-read from the response. */
  async moveTask(listId: string, taskId: string, target: MoveTarget): Promise<void> {
    this.requireTask(listId, taskId);
    await this.run(
      [listId],
      async (gen) => {
        const moved = await this.api.moveTask(listId, taskId, target);
        this.assertGen(gen);
        this.putTask({ ...moved, listId });
        await this.reloadAfterWrite(listId, gen);
      },
      () => this.removeTask(listId, taskId),
    );
  }

  async moveToList(listId: string, taskId: string, destinationListId: string): Promise<void> {
    this.requireTask(listId, taskId);
    if (listId === destinationListId) return;
    await this.run(
      [listId, destinationListId],
      async (gen) => {
        await this.api.moveTask(listId, taskId, { destinationTasklist: destinationListId });
        this.assertGen(gen);
        this.removeTask(listId, taskId);
        await Promise.all([
          this.reloadAfterWrite(listId, gen),
          this.reloadAfterWrite(destinationListId, gen),
        ]);
      },
      () => this.removeTask(listId, taskId),
    );
  }

  /** Hides completed tasks in native clients (`tasks.clear`); callers must confirm first. */
  async clearCompleted(listId: string): Promise<void> {
    await this.run([listId], async (gen) => {
      await this.api.clearCompleted(listId);
      this.assertGen(gen);
      for (const task of this.cachedTasks(listId).values()) {
        if (task.status === 'completed') this.putTask({ ...task, hidden: true });
      }
      await this.reloadAfterWrite(listId, gen);
    });
  }

  // ---- internals ---------------------------------------------------------------------------

  private cachedTasks(listId: string): Map<string, TaskRecord> {
    return this.cache.get(listId) ?? new Map();
  }

  private statusOf(listId: string): ListStatus {
    return this.statuses.get(listId) ?? 'loading';
  }

  private requireTask(listId: string, taskId: string): TaskRecord {
    const record = this.getTask(listId, taskId);
    if (!record) throw new ValidationError('missing');
    return record;
  }

  private assertGen(gen: number): void {
    if (gen !== this.gen) throw new DiscardedError();
  }

  /** Re-reads a list after a structural change; a failure leaves the list flagged as failed. */
  private async reloadAfterWrite(listId: string, gen: number): Promise<void> {
    const result = await this.refreshList(listId);
    if (result.discarded) throw new DiscardedError();
    this.assertGen(gen);
  }

  private putTask(record: TaskRecord): void {
    let tasks = this.cache.get(record.listId);
    if (!tasks) {
      tasks = new Map();
      this.cache.set(record.listId, tasks);
    }
    tasks.set(record.id, record);
    this.journals.forEach((journal) => journal.set(taskKey(record.listId, record.id), 'put'));
  }

  private removeTask(listId: string, taskId: string): void {
    const tasks = this.cache.get(listId);
    if (!tasks?.has(taskId)) return;
    const ids = [
      taskId,
      ...[...tasks.values()].filter((t) => t.parent === taskId).map((t) => t.id),
    ];
    for (const id of ids) {
      tasks.delete(id);
      this.journals.forEach((journal) => journal.set(taskKey(listId, id), 'del'));
    }
  }

  /** Queues a write and reports its outcome; `onNotFound` removes the stale local record. */
  private async run<T>(
    keys: string[],
    job: (gen: number) => Promise<T>,
    onNotFound?: () => void,
  ): Promise<T> {
    const gen = this.gen;
    try {
      const result = await this.queue.enqueue(keys, () => {
        this.assertGen(gen);
        return job(gen);
      });
      if (this.failure?.source === 'mutation') this.failure = null;
      this.commit();
      return result;
    } catch (error) {
      if (error instanceof DiscardedError) throw error;
      if (isNotFound(error)) onNotFound?.();
      this.failure = { source: 'mutation', error };
      this.commit();
      throw error;
    }
  }

  /**
   * Optimistic field update: the change is visible at once, reconciled with the server response on
   * success and undone (only where nobody changed the field since) on failure (spec §6).
   */
  private async mutateTask(
    listId: string,
    taskId: string,
    changes: Changes,
    call: () => Promise<Task>,
  ): Promise<void> {
    const before = this.requireTask(listId, taskId);
    this.putTask(applyChanges(before, changes));
    this.commit();
    try {
      const server = await this.run([listId], async (gen) => {
        const task = await call();
        this.assertGen(gen);
        return task;
      });
      const current = this.getTask(listId, taskId);
      if (current) {
        const merged = { ...current, listId, updated: server.updated, etag: server.etag };
        const fromServer: Changes = {};
        for (const field of Object.keys(changes) as Field[]) fromServer[field] = server[field];
        this.putTask(applyChanges(merged, fromServer));
      }
      this.commit();
    } catch (error) {
      if (error instanceof DiscardedError) throw error;
      if (isNotFound(error)) this.removeTask(listId, taskId);
      else this.revert(listId, taskId, before, changes);
      this.commit();
      throw error;
    }
  }

  private revert(listId: string, taskId: string, before: TaskRecord, changes: Changes): void {
    const current = this.getTask(listId, taskId);
    if (!current) return;
    const undo: Changes = {};
    for (const field of Object.keys(changes) as Field[]) {
      if (current[field] === changes[field]) undo[field] = before[field];
    }
    this.putTask(applyChanges(current, undo));
  }

  private commit(): void {
    this.snapshot = null;
    for (const listener of [...this.listeners]) listener();
  }

  private buildSnapshot(): RepoSnapshot {
    const tasks: TaskRecord[] = [];
    for (const list of this.cache.values()) tasks.push(...list.values());
    const listStatus: Record<string, ListStatus> = {};
    for (const list of this.lists) listStatus[list.id] = this.statusOf(list.id);
    const paused = this.queue.isPaused;
    const busy = this.refreshing.size > 0 || (this.queue.pending > 0 && !paused);
    return {
      lists: this.lists.map(toListView),
      tasks,
      listStatus,
      loaded: this.loaded,
      complete: this.loaded && this.lists.every((list) => this.statuses.get(list.id) === 'loaded'),
      sync: this.failure ? 'error' : busy ? 'updating' : 'idle',
      lastRefreshed: this.lastRefreshed,
      pending: this.queue.pending,
      paused,
      error: this.failure?.error ?? null,
    };
  }
}
