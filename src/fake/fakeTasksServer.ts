import type { Task, TaskList } from '../domain/types';
import { MAX_NOTES_LENGTH, MAX_SUBTASKS_PER_TASK, MAX_TITLE_LENGTH } from '../domain/types';

/** Marker string that must never appear in a production bundle (checked by check-bundle.mjs). */
export const FAKE_BACKEND_SENTINEL = 'ALTTODO_FAKE_BACKEND_SENTINEL_7f3a';

export interface FakeRequest {
  method: string;
  url: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  body?: unknown;
}

export interface FakeResponse {
  status: number;
  headers: Record<string, string>;
  body?: unknown;
}

export type FakeOutcome = FakeResponse | { network: true } | { hang: true };

export interface Fault {
  match: (request: FakeRequest) => boolean;
  /** Number of matching requests to fail; defaults to 1. */
  times?: number;
  status?: number;
  headers?: Record<string, string>;
  body?: unknown;
  network?: boolean;
  hang?: boolean;
  /** Apply the request on the server first, then lose the response (ambiguous outcome). */
  afterApply?: boolean;
}

export interface FakeUser {
  sub: string;
  email?: string;
  name?: string;
  picture?: string;
}

export const DEFAULT_FAKE_USER: FakeUser = {
  sub: 'fake-user-1',
  email: 'demo@example.test',
  name: 'Demo User',
};

interface StoredTask extends Omit<Task, 'position' | 'parent'> {
  parent?: string;
  /** Test hook: hidden tasks completed in first-party clients. */
  deadline?: unknown;
}

interface StoredList extends TaskList {
  isDefault?: boolean;
  order: Map<string, string[]>;
  tasks: Map<string, StoredTask>;
  /** Stable sibling positions: inserting a task never changes the position of its siblings. */
  positions: Map<string, bigint>;
}

const STEP = 1_000_000_000_000_000n;
const USERINFO_URL = 'https://www.googleapis.com/oauth2/v3/userinfo';
const TASKS_PREFIX = 'https://tasks.googleapis.com/tasks/v1';

function pad(n: bigint): string {
  return n.toString().padStart(20, '0');
}

function errorResponse(status: number, message: string, reason = 'invalid'): FakeResponse {
  return {
    status,
    headers: {},
    body: {
      error: {
        code: status,
        message,
        errors: [{ message, domain: 'global', reason }],
        status: status === 400 ? 'INVALID_ARGUMENT' : 'ERROR',
      },
    },
  };
}

const json = (body: unknown, status = 200): FakeResponse => ({ status, headers: {}, body });
const noContent = (): FakeResponse => ({ status: 204, headers: {} });

/**
 * In-memory stand-in for the Google Tasks REST API (spec §2 fake mode and §11 MSW tests).
 * It honours the documented query parameters, pagination, PATCH semantics and move restrictions.
 */
export class FakeTasksServer {
  readonly name = FAKE_BACKEND_SENTINEL;
  readonly requests: FakeRequest[] = [];
  beforeHandle: ((request: FakeRequest) => Promise<void> | void) | undefined;
  private lists: StoredList[] = [];
  private faults: (Fault & { remaining: number })[] = [];
  private tokens = new Map<string, FakeUser>();
  private counter = 0;
  private clock: () => Date = () => new Date();

  setClock(clock: () => Date): void {
    this.clock = clock;
  }

  private nextId(prefix: string): string {
    this.counter += 1;
    return `${prefix}${this.counter}`;
  }

  private touch(item: { updated?: string; etag?: string }): void {
    item.updated = this.clock().toISOString();
    item.etag = `"${this.nextId('e')}"`;
  }

  // ---- auth -------------------------------------------------------------------------------
  issueToken(user: FakeUser = DEFAULT_FAKE_USER): string {
    const token = `fake-token-${this.nextId('')}`;
    this.tokens.set(token, user);
    return token;
  }

  revokeToken(token: string): void {
    this.tokens.delete(token);
  }

  revokeAllTokens(): void {
    this.tokens.clear();
  }

  // ---- faults -----------------------------------------------------------------------------
  fail(fault: Fault): void {
    this.faults.push({ ...fault, remaining: fault.times ?? 1 });
  }

  clearFaults(): void {
    this.faults = [];
  }

  // ---- direct data access for tests and seeding -------------------------------------------
  addList(title: string, options: { id?: string; isDefault?: boolean } = {}): TaskList {
    const list: StoredList = {
      id: options.id ?? this.nextId('list-'),
      title,
      kind: 'tasks#taskList',
      order: new Map(),
      tasks: new Map(),
      positions: new Map(),
      ...(options.isDefault ? { isDefault: true } : {}),
    };
    this.touch(list);
    this.lists.push(list);
    return this.publicList(list);
  }

  addTask(
    listId: string,
    init: Partial<StoredTask> & { title: string; parent?: string },
    previous?: string,
  ): Task {
    const list = this.mustList(listId);
    const task: StoredTask = {
      kind: 'tasks#task',
      status: 'needsAction',
      id: init.id ?? this.nextId('task-'),
      ...init,
    };
    this.touch(task);
    list.tasks.set(task.id, task);
    this.place(list, task.id, task.parent, previous);
    return this.publicTask(list, task);
  }

  /** Simulates an edit made by a native Google client (authoritative on the next refresh). */
  externalEdit(listId: string, taskId: string, changes: Partial<StoredTask>): void {
    const list = this.mustList(listId);
    const task = list.tasks.get(taskId);
    if (!task) throw new Error(`No task ${taskId}`);
    Object.assign(task, changes);
    this.touch(task);
  }

  externalDelete(listId: string, taskId: string): void {
    this.removeTaskAndChildren(this.mustList(listId), taskId);
  }

  getTaskSnapshot(listId: string, taskId: string): Task | undefined {
    const list = this.lists.find((l) => l.id === listId);
    const task = list?.tasks.get(taskId);
    return list && task ? this.publicTask(list, task) : undefined;
  }

  getTasksSnapshot(listId: string): Task[] {
    const list = this.mustList(listId);
    return [...list.tasks.values()].map((t) => this.publicTask(list, t));
  }

  getListsSnapshot(): TaskList[] {
    return this.lists.map((l) => this.publicList(l));
  }

  reset(): void {
    this.lists = [];
    this.faults = [];
    this.requests.length = 0;
    this.tokens.clear();
    this.counter = 0;
    this.beforeHandle = undefined;
  }

  // ---- structure helpers -----------------------------------------------------------------
  private mustList(id: string): StoredList {
    const list = this.lists.find((l) => l.id === id);
    if (!list) throw new Error(`No list ${id}`);
    return list;
  }

  private publicList(list: StoredList): TaskList {
    return {
      id: list.id,
      title: list.title,
      kind: 'tasks#taskList',
      ...(list.updated === undefined ? {} : { updated: list.updated }),
      ...(list.etag === undefined ? {} : { etag: list.etag }),
    };
  }

  private positionOf(list: StoredList, task: StoredTask): string {
    return pad(list.positions.get(task.id) ?? STEP);
  }

  private publicTask(list: StoredList, task: StoredTask): Task {
    const { ...rest } = task;
    return { ...rest, position: this.positionOf(list, task) };
  }

  private place(list: StoredList, taskId: string, parent: string | undefined, previous?: string) {
    for (const ids of list.order.values()) {
      const at = ids.indexOf(taskId);
      if (at >= 0) ids.splice(at, 1);
    }
    const key = parent ?? '';
    const siblings = list.order.get(key) ?? [];
    const index = previous === undefined ? 0 : siblings.indexOf(previous) + 1;
    siblings.splice(index, 0, taskId);
    list.order.set(key, siblings);
    this.assignPosition(list, siblings, taskId);
    const task = list.tasks.get(taskId);
    if (task) {
      if (parent === undefined) delete task.parent;
      else task.parent = parent;
    }
  }

  /** Gives `taskId` a position between its neighbours, renumbering the siblings only if needed. */
  private assignPosition(list: StoredList, siblings: string[], taskId: string): void {
    const at = (offset: number): bigint | undefined => {
      const id = siblings[siblings.indexOf(taskId) + offset];
      return id === undefined ? undefined : list.positions.get(id);
    };
    const low = at(-1) ?? 0n;
    const high = at(1);
    const value = high === undefined ? low + STEP : (low + high) / 2n;
    if (value <= low || (high !== undefined && value >= high)) {
      siblings.forEach((id, i) => list.positions.set(id, BigInt(i + 1) * STEP));
      return;
    }
    list.positions.set(taskId, value);
  }

  private removeTaskAndChildren(list: StoredList, taskId: string): void {
    const children = list.order.get(taskId) ?? [];
    for (const child of [...children]) this.removeTaskAndChildren(list, child);
    list.order.delete(taskId);
    for (const ids of list.order.values()) {
      const at = ids.indexOf(taskId);
      if (at >= 0) ids.splice(at, 1);
    }
    list.tasks.delete(taskId);
  }

  // ---- request handling ------------------------------------------------------------------
  async handle(request: FakeRequest, signal?: AbortSignal): Promise<FakeOutcome> {
    this.requests.push({ ...request, body: structuredCloneSafe(request.body) });
    await this.beforeHandle?.(request);

    const fault = this.faults.find((f) => f.remaining > 0 && f.match(request));
    if (fault) {
      fault.remaining -= 1;
      if (fault.afterApply) this.route(request);
      if (fault.hang) {
        await new Promise<never>((_, reject) => {
          signal?.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError')),
          );
        });
      }
      if (fault.network) return { network: true };
      return {
        status: fault.status ?? 500,
        headers: fault.headers ?? {},
        body:
          fault.body ?? errorResponse(fault.status ?? 500, 'Injected fault', 'backendError').body,
      };
    }
    return this.route(request);
  }

  private route(request: FakeRequest): FakeResponse {
    if (request.url.startsWith(USERINFO_URL)) return this.userinfo(request);
    const token = /^Bearer (.+)$/.exec(request.headers['authorization'] ?? '')?.[1];
    if (!token || !this.tokens.has(token)) {
      return {
        status: 401,
        headers: {},
        body: { error: { code: 401, message: 'Invalid Credentials', status: 'UNAUTHENTICATED' } },
      };
    }
    const path = request.url.startsWith(TASKS_PREFIX) ? request.path : '';
    const m = request.method;
    const at = (pattern: RegExp): string[] | undefined => {
      const found = pattern.exec(path);
      return found?.slice(1).map((part) => decodeURIComponent(part));
    };
    let ids: string[] | undefined;
    if (at(/^\/users\/@me\/lists$/)) {
      if (m === 'GET') return this.listLists(request);
      if (m === 'POST') return this.createList(request);
    } else if ((ids = at(/^\/users\/@me\/lists\/([^/]+)$/))) {
      if (m === 'PATCH') return this.renameList(ids[0] ?? '', request);
      if (m === 'DELETE') return this.deleteList(ids[0] ?? '');
    } else if ((ids = at(/^\/lists\/([^/]+)\/tasks$/))) {
      if (m === 'GET') return this.listTasks(ids[0] ?? '', request);
      if (m === 'POST') return this.insert(ids[0] ?? '', request);
    } else if ((ids = at(/^\/lists\/([^/]+)\/tasks\/([^/]+)\/move$/))) {
      if (m === 'POST') return this.move(ids[0] ?? '', ids[1] ?? '', request);
    } else if ((ids = at(/^\/lists\/([^/]+)\/tasks\/([^/]+)$/))) {
      if (m === 'GET') return this.getTask(ids[0] ?? '', ids[1] ?? '');
      if (m === 'PATCH') return this.patch(ids[0] ?? '', ids[1] ?? '', request);
      if (m === 'DELETE') return this.deleteTask(ids[0] ?? '', ids[1] ?? '');
    } else if ((ids = at(/^\/lists\/([^/]+)\/clear$/))) {
      if (m === 'POST') return this.clear(ids[0] ?? '');
    }
    return errorResponse(404, `Not Found: ${m} ${path}`, 'notFound');
  }

  private userinfo(request: FakeRequest): FakeResponse {
    const token = /^Bearer (.+)$/.exec(request.headers['authorization'] ?? '')?.[1];
    const user = token ? this.tokens.get(token) : undefined;
    return user ? json(user) : errorResponse(401, 'Invalid Credentials');
  }

  private page<T>(items: T[], request: FakeRequest): { items: T[]; nextPageToken?: string } {
    const max = Math.min(Math.max(Number(request.query['maxResults'] ?? 20) || 20, 1), 100);
    const start = Number(request.query['pageToken']?.replace(/^p/, '') ?? 0) || 0;
    const slice = items.slice(start, start + max);
    const next = start + max < items.length ? { nextPageToken: `p${start + max}` } : {};
    return { items: slice, ...next };
  }

  private listLists(request: FakeRequest): FakeResponse {
    const page = this.page(
      this.lists.map((l) => this.publicList(l)),
      request,
    );
    return json({ kind: 'tasks#taskLists', ...page });
  }

  private createList(request: FakeRequest): FakeResponse {
    const title = (request.body as { title?: unknown } | undefined)?.title;
    if (typeof title !== 'string' || title === '') return errorResponse(400, 'Invalid Value');
    return json(this.addList(title));
  }

  private renameList(id: string, request: FakeRequest): FakeResponse {
    const list = this.lists.find((l) => l.id === id);
    if (!list) return errorResponse(404, 'Task list not found', 'notFound');
    const title = (request.body as { title?: unknown } | undefined)?.title;
    if (typeof title !== 'string' || title === '') return errorResponse(400, 'Invalid Value');
    list.title = title;
    this.touch(list);
    return json(this.publicList(list));
  }

  private deleteList(id: string): FakeResponse {
    const list = this.lists.find((l) => l.id === id);
    if (!list) return errorResponse(404, 'Task list not found', 'notFound');
    if (list.isDefault) return errorResponse(400, 'The default task list cannot be deleted');
    this.lists = this.lists.filter((l) => l !== list);
    return noContent();
  }

  private flag(request: FakeRequest, name: string, fallback: boolean): boolean {
    const value = request.query[name];
    return value === undefined ? fallback : value === 'true';
  }

  private listTasks(listId: string, request: FakeRequest): FakeResponse {
    const list = this.lists.find((l) => l.id === listId);
    if (!list) return errorResponse(404, 'Task list not found', 'notFound');
    const showCompleted = this.flag(request, 'showCompleted', true);
    const showHidden = this.flag(request, 'showHidden', false);
    const showDeleted = this.flag(request, 'showDeleted', false);
    const showAssigned = this.flag(request, 'showAssigned', false);
    const visible = [...list.tasks.values()].filter(
      (t) =>
        (showCompleted || t.status !== 'completed') &&
        (showHidden || !t.hidden) &&
        (showDeleted || !t.deleted) &&
        (showAssigned || t.assignmentInfo === undefined),
    );
    const page = this.page(
      visible.map((t) => this.publicTask(list, t)),
      request,
    );
    return json({ kind: 'tasks#tasks', ...page });
  }

  private getTask(listId: string, taskId: string): FakeResponse {
    const list = this.lists.find((l) => l.id === listId);
    const task = list?.tasks.get(taskId);
    if (!list || !task) return errorResponse(404, 'Task not found', 'notFound');
    return json(this.publicTask(list, task));
  }

  private validateFields(body: Record<string, unknown>): FakeResponse | undefined {
    if (
      'title' in body &&
      (typeof body['title'] !== 'string' || body['title'].length > MAX_TITLE_LENGTH)
    ) {
      return errorResponse(400, 'Invalid title');
    }
    const notes = body['notes'];
    if (
      notes !== undefined &&
      notes !== null &&
      (typeof notes !== 'string' || notes.length > MAX_NOTES_LENGTH)
    ) {
      return errorResponse(400, 'Invalid notes');
    }
    return undefined;
  }

  private applyFields(task: StoredTask, body: Record<string, unknown>): void {
    if (typeof body['title'] === 'string') task.title = body['title'];
    if ('notes' in body) {
      if (typeof body['notes'] === 'string') task.notes = body['notes'];
      else delete task.notes;
    }
    if (body['status'] === 'completed') {
      task.status = 'completed';
      if (typeof body['completed'] !== 'string') task.completed = this.clock().toISOString();
    } else if (body['status'] === 'needsAction') {
      task.status = 'needsAction';
    }
    if (body['completed'] === null) delete task.completed;
    if ('due' in body) {
      const due = body['due'];
      if (typeof due === 'string' && /^\d{4}-\d{2}-\d{2}/.test(due))
        task.due = `${due.slice(0, 10)}T00:00:00.000Z`;
      else if (due === null) delete task.due;
    }
  }

  private insert(listId: string, request: FakeRequest): FakeResponse {
    const list = this.lists.find((l) => l.id === listId);
    if (!list) return errorResponse(404, 'Task list not found', 'notFound');
    const body = (request.body ?? {}) as Record<string, unknown>;
    const invalid = this.validateFields(body);
    if (invalid) return invalid;
    const parent = request.query['parent'];
    const previous = request.query['previous'];
    const placement = this.checkPlacement(list, undefined, parent, previous);
    if (placement) return placement;
    const task: StoredTask = {
      kind: 'tasks#task',
      id: this.nextId('task-'),
      title: '',
      status: 'needsAction',
    };
    this.applyFields(task, body);
    this.touch(task);
    list.tasks.set(task.id, task);
    this.place(list, task.id, parent, previous);
    return json(this.publicTask(list, task));
  }

  private patch(listId: string, taskId: string, request: FakeRequest): FakeResponse {
    const list = this.lists.find((l) => l.id === listId);
    const task = list?.tasks.get(taskId);
    if (!list || !task) return errorResponse(404, 'Task not found', 'notFound');
    const body = (request.body ?? {}) as Record<string, unknown>;
    const invalid = this.validateFields(body);
    if (invalid) return invalid;
    if (task.assignmentInfo !== undefined && 'notes' in body) {
      return errorResponse(400, 'Notes cannot be edited on assigned tasks');
    }
    this.applyFields(task, body);
    this.touch(task);
    return json(this.publicTask(list, task));
  }

  private deleteTask(listId: string, taskId: string): FakeResponse {
    const list = this.lists.find((l) => l.id === listId);
    if (!list?.tasks.has(taskId)) return errorResponse(404, 'Task not found', 'notFound');
    this.removeTaskAndChildren(list, taskId);
    return noContent();
  }

  /** Move/insert restrictions from spec §6. */
  private checkPlacement(
    list: StoredList,
    task: StoredTask | undefined,
    parentId: string | undefined,
    previousId: string | undefined,
  ): FakeResponse | undefined {
    const parent = parentId === undefined ? undefined : list.tasks.get(parentId);
    if (parentId !== undefined) {
      if (!parent) return errorResponse(400, 'Parent task not found');
      if (parent.hidden) return errorResponse(400, 'Parent task is hidden');
      if (parent.assignmentInfo !== undefined || parent.recurrence !== undefined) {
        return errorResponse(400, 'Assigned or repeating tasks cannot have subtasks');
      }
      if (parent.parent !== undefined) return errorResponse(400, 'Subtasks cannot be nested');
      if ((list.order.get(parentId)?.length ?? 0) >= MAX_SUBTASKS_PER_TASK) {
        return errorResponse(400, 'Too many subtasks');
      }
      if (task) {
        if (task.assignmentInfo !== undefined || task.recurrence !== undefined) {
          return errorResponse(400, 'Assigned or repeating tasks cannot become subtasks');
        }
        if ((list.order.get(task.id)?.length ?? 0) > 0) {
          return errorResponse(400, 'A task with subtasks cannot become a subtask');
        }
        if (task.hidden && task.status === 'completed') {
          return errorResponse(400, 'Completed hidden tasks cannot be nested');
        }
      }
    }
    if (previousId !== undefined) {
      const previous = list.tasks.get(previousId);
      if (!previous) return errorResponse(400, 'Previous task not found');
      if (previous.hidden) return errorResponse(400, 'Previous task is hidden');
      if ((previous.parent ?? undefined) !== parentId) {
        return errorResponse(400, 'Previous task is not a sibling');
      }
      if (task?.hidden && task.status === 'completed') {
        return errorResponse(400, 'Completed hidden tasks can only move to the first position');
      }
    }
    return undefined;
  }

  private move(listId: string, taskId: string, request: FakeRequest): FakeResponse {
    const list = this.lists.find((l) => l.id === listId);
    const task = list?.tasks.get(taskId);
    if (!list || !task) return errorResponse(404, 'Task not found', 'notFound');
    const destinationId = request.query['destinationTasklist'];
    const parent = request.query['parent'];
    const previous = request.query['previous'];
    if (destinationId !== undefined && destinationId !== listId) {
      const destination = this.lists.find((l) => l.id === destinationId);
      if (!destination) return errorResponse(404, 'Destination list not found', 'notFound');
      if (task.recurrence !== undefined) {
        return errorResponse(400, 'Repeating tasks cannot move between lists');
      }
      const invalid = this.checkPlacement(destination, task, parent, previous);
      if (invalid) return invalid;
      return this.moveAcrossLists(list, destination, task, parent, previous);
    }
    const invalid = this.checkPlacement(list, task, parent, previous);
    if (invalid) return invalid;
    this.place(list, taskId, parent, previous);
    this.touch(task);
    return json(this.publicTask(list, task));
  }

  private moveAcrossLists(
    from: StoredList,
    to: StoredList,
    task: StoredTask,
    parent: string | undefined,
    previous: string | undefined,
  ): FakeResponse {
    const children = (from.order.get(task.id) ?? []).map((id) => from.tasks.get(id));
    const moved: StoredTask[] = [task, ...children.filter((c): c is StoredTask => c !== undefined)];
    for (const item of moved) {
      from.tasks.delete(item.id);
      for (const ids of from.order.values()) {
        const at = ids.indexOf(item.id);
        if (at >= 0) ids.splice(at, 1);
      }
      to.tasks.set(item.id, item);
    }
    from.order.delete(task.id);
    this.place(to, task.id, parent, previous);
    children.forEach((child, index) => {
      if (child)
        this.place(to, child.id, task.id, index === 0 ? undefined : children[index - 1]?.id);
    });
    this.touch(task);
    return json(this.publicTask(to, task));
  }

  private clear(listId: string): FakeResponse {
    const list = this.lists.find((l) => l.id === listId);
    if (!list) return errorResponse(404, 'Task list not found', 'notFound');
    for (const task of list.tasks.values()) {
      if (task.status === 'completed') {
        task.hidden = true;
        this.touch(task);
      }
    }
    return noContent();
  }
}

function structuredCloneSafe<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

export function requestFromUrl(
  method: string,
  url: string,
  headers: Record<string, string>,
  body: unknown,
): FakeRequest {
  const parsed = new URL(url);
  const query: Record<string, string> = {};
  parsed.searchParams.forEach((value, key) => {
    query[key] = value;
  });
  const path = parsed.pathname.startsWith('/tasks/v1')
    ? parsed.pathname.slice('/tasks/v1'.length)
    : parsed.pathname;
  return {
    method: method.toUpperCase(),
    url: `${parsed.origin}${parsed.pathname}`,
    path,
    query,
    headers,
    body,
  };
}
