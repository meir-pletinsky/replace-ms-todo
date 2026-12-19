export type TaskStatus = 'needsAction' | 'completed';

export interface TaskLink {
  type?: string;
  description?: string;
  link?: string;
}

/** Native Google Tasks `Task` resource (spec §3). Only native fields; no app metadata. */
export interface Task {
  id: string;
  title: string;
  notes?: string;
  status: TaskStatus;
  /** RFC 3339 timestamp at UTC midnight; only the YYYY-MM-DD part is meaningful. */
  due?: string;
  /** Native read-only "must be done by" field. Never written by the app. */
  deadline?: unknown;
  completed?: string;
  deleted?: boolean;
  hidden?: boolean;
  parent?: string;
  /** Digit string; compared lexicographically as a string, never parsed as a number. */
  position: string;
  updated?: string;
  etag?: string;
  links?: TaskLink[];
  webViewLink?: string;
  assignmentInfo?: unknown;
  /** Not documented by the API; if present the task is treated as repeating (spec §6). */
  recurrence?: unknown;
  kind?: string;
  selfLink?: string;
}

/** Native Google Tasks `TaskList` resource. */
export interface TaskList {
  id: string;
  title: string;
  updated?: string;
  etag?: string;
  kind?: string;
  selfLink?: string;
}

/** A list as the UI sees it: `title` is the display name, with the imported marker removed. */
export interface ListView extends TaskList {
  imported: boolean;
}

/** A task together with the list it belongs to (the cache key is `(listId, id)`). */
export type TaskRecord = Task & { listId: string };

export const MAX_TITLE_LENGTH = 1024;
export const MAX_NOTES_LENGTH = 8192;
export const MAX_SUBTASKS_PER_TASK = 2000;

export function taskKey(listId: string, taskId: string): string {
  return `${listId}\u0000${taskId}`;
}
