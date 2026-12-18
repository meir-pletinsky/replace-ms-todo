/** The subset of the Microsoft Graph To Do resources the importer reads (read-only, `Tasks.Read`). */
export interface GraphTodoList {
  id: string;
  displayName?: string;
  wellknownListName?: string;
}

export interface GraphChecklistItem {
  id?: string;
  displayName?: string;
  isChecked?: boolean;
}

export interface GraphDateTimeZone {
  dateTime?: string;
  timeZone?: string;
}

export interface GraphTodoTask {
  id: string;
  title?: string;
  importance?: string;
  status?: string;
  body?: { content?: string; contentType?: string } | null;
  dueDateTime?: GraphDateTimeZone | null;
  completedDateTime?: GraphDateTimeZone | null;
  reminderDateTime?: GraphDateTimeZone | null;
  isReminderOn?: boolean;
  recurrence?: unknown;
  categories?: string[];
  createdDateTime?: string;
  hasAttachments?: boolean;
  linkedResources?: unknown[];
  checklistItems?: GraphChecklistItem[];
}

export interface GraphListWithTasks {
  list: GraphTodoList;
  tasks: GraphTodoTask[];
}
