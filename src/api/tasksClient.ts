import type { Task, TaskList, TaskStatus } from '../domain/types';
import type { HttpClient } from './http';

export const TASKS_API_BASE = 'https://tasks.googleapis.com/tasks/v1';
export const PAGE_SIZE = 100;

export interface NewTaskBody {
  title: string;
  notes?: string;
  status?: TaskStatus;
  /** RFC 3339 timestamp at UTC midnight. */
  due?: string;
}

/** Only the fields the user changed (spec §6). `position`, `parent` and `deadline` are never sent. */
export interface TaskPatch {
  title?: string;
  notes?: string | null;
  status?: TaskStatus;
  due?: string | null;
  completed?: null;
}

export interface PlacementOptions {
  parent?: string | undefined;
  previous?: string | undefined;
}

export interface MoveOptions extends PlacementOptions {
  destinationTasklist?: string | undefined;
}

export interface TasksApi {
  listTaskLists(signal?: AbortSignal): Promise<TaskList[]>;
  listTasks(listId: string, signal?: AbortSignal): Promise<Task[]>;
  createTaskList(title: string): Promise<TaskList>;
  renameTaskList(listId: string, title: string): Promise<TaskList>;
  deleteTaskList(listId: string): Promise<void>;
  getTask(listId: string, taskId: string, signal?: AbortSignal): Promise<Task>;
  insertTask(listId: string, body: NewTaskBody, placement?: PlacementOptions): Promise<Task>;
  patchTask(listId: string, taskId: string, patch: TaskPatch): Promise<Task>;
  deleteTask(listId: string, taskId: string): Promise<void>;
  moveTask(listId: string, taskId: string, options?: MoveOptions): Promise<Task>;
  clearCompleted(listId: string): Promise<void>;
}

interface Page<T> {
  items?: T[];
  nextPageToken?: string;
}

function normaliseTask(raw: Partial<Task> & { id: string }): Task {
  return {
    ...raw,
    title: raw.title ?? '',
    status: raw.status === 'completed' ? 'completed' : 'needsAction',
    position: raw.position ?? '',
  };
}

function normaliseList(raw: Partial<TaskList> & { id: string }): TaskList {
  return { ...raw, title: raw.title ?? '' };
}

const enc = encodeURIComponent;

export class TasksClient implements TasksApi {
  constructor(private readonly http: HttpClient) {}

  private async collect<T>(
    url: string,
    query: Record<string, string | number | boolean | undefined>,
    signal: AbortSignal | undefined,
  ): Promise<T[]> {
    const items: T[] = [];
    let pageToken: string | undefined;
    do {
      const page: Page<T> = await this.http.request<Page<T>>({
        method: 'GET',
        url,
        query: { ...query, maxResults: PAGE_SIZE, pageToken },
        signal,
      });
      items.push(...(page.items ?? []));
      pageToken = page.nextPageToken || undefined;
    } while (pageToken !== undefined);
    return items;
  }

  async listTaskLists(signal?: AbortSignal): Promise<TaskList[]> {
    const raw = await this.collect<Partial<TaskList> & { id: string }>(
      `${TASKS_API_BASE}/users/@me/lists`,
      {},
      signal,
    );
    return raw.map(normaliseList);
  }

  async listTasks(listId: string, signal?: AbortSignal): Promise<Task[]> {
    const raw = await this.collect<Partial<Task> & { id: string }>(
      `${TASKS_API_BASE}/lists/${enc(listId)}/tasks`,
      { showCompleted: true, showHidden: true, showDeleted: false, showAssigned: false },
      signal,
    );
    return raw.map(normaliseTask);
  }

  async createTaskList(title: string): Promise<TaskList> {
    const raw = await this.http.request<Partial<TaskList> & { id: string }>({
      method: 'POST',
      url: `${TASKS_API_BASE}/users/@me/lists`,
      body: { title },
    });
    return normaliseList(raw);
  }

  async renameTaskList(listId: string, title: string): Promise<TaskList> {
    const raw = await this.http.request<Partial<TaskList> & { id: string }>({
      method: 'PATCH',
      url: `${TASKS_API_BASE}/users/@me/lists/${enc(listId)}`,
      body: { title },
    });
    return normaliseList(raw);
  }

  async deleteTaskList(listId: string): Promise<void> {
    await this.http.request<void>({
      method: 'DELETE',
      url: `${TASKS_API_BASE}/users/@me/lists/${enc(listId)}`,
    });
  }

  async getTask(listId: string, taskId: string, signal?: AbortSignal): Promise<Task> {
    const raw = await this.http.request<Partial<Task> & { id: string }>({
      method: 'GET',
      url: `${TASKS_API_BASE}/lists/${enc(listId)}/tasks/${enc(taskId)}`,
      signal,
    });
    return normaliseTask(raw);
  }

  async insertTask(
    listId: string,
    body: NewTaskBody,
    placement: PlacementOptions = {},
  ): Promise<Task> {
    const raw = await this.http.request<Partial<Task> & { id: string }>({
      method: 'POST',
      url: `${TASKS_API_BASE}/lists/${enc(listId)}/tasks`,
      query: { parent: placement.parent, previous: placement.previous },
      body,
    });
    return normaliseTask(raw);
  }

  async patchTask(listId: string, taskId: string, patch: TaskPatch): Promise<Task> {
    const raw = await this.http.request<Partial<Task> & { id: string }>({
      method: 'PATCH',
      url: `${TASKS_API_BASE}/lists/${enc(listId)}/tasks/${enc(taskId)}`,
      body: patch,
    });
    return normaliseTask(raw);
  }

  async deleteTask(listId: string, taskId: string): Promise<void> {
    await this.http.request<void>({
      method: 'DELETE',
      url: `${TASKS_API_BASE}/lists/${enc(listId)}/tasks/${enc(taskId)}`,
    });
  }

  async moveTask(listId: string, taskId: string, options: MoveOptions = {}): Promise<Task> {
    const raw = await this.http.request<Partial<Task> & { id: string }>({
      method: 'POST',
      url: `${TASKS_API_BASE}/lists/${enc(listId)}/tasks/${enc(taskId)}/move`,
      query: {
        parent: options.parent,
        previous: options.previous,
        destinationTasklist: options.destinationTasklist,
      },
      idempotent: true,
    });
    return normaliseTask(raw);
  }

  async clearCompleted(listId: string): Promise<void> {
    await this.http.request<void>({
      method: 'POST',
      url: `${TASKS_API_BASE}/lists/${enc(listId)}/clear`,
      idempotent: true,
    });
  }
}
