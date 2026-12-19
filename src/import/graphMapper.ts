import { ymdFromDue } from '../domain/dates';
import { decodeTitle, normalizeUserText, STAR, truncateAtCodePoint } from '../domain/title';
import { MAX_NOTES_LENGTH, MAX_TITLE_LENGTH } from '../domain/types';
import { MAX_LIST_NAME_LENGTH, sanitizeListName } from '../domain/listMarker';
import type {
  GraphChecklistItem,
  GraphListWithTasks,
  GraphTodoList,
  GraphTodoTask,
} from './graphTypes';
import { htmlToText } from './htmlText';
import { UNTITLED, type ImportPlan, type PlannedList, type PlannedTask } from './plan';
import type { ReportEntry } from './report';

interface Context {
  listId: string;
  list: string;
  report: ReportEntry[];
}

const MIDNIGHT = /T00:00(?::00(?:\.0+)?)?$/;

function mapTitle(
  rawTitle: string | undefined,
  high: boolean,
  ctx: Context,
): { text: string; important: boolean } {
  const decoded = decodeTitle(normalizeUserText(rawTitle ?? ''));
  let text = normalizeUserText(decoded.text);
  let important = decoded.important || high;
  if (text === '') {
    text = UNTITLED;
    important = false;
    ctx.report.push({ kind: 'untitled', listId: ctx.listId, list: ctx.list });
  }
  const limited = truncateAtCodePoint(text, MAX_TITLE_LENGTH - (important ? STAR.length : 0));
  if (limited.truncated) {
    ctx.report.push({
      kind: 'truncated_title',
      listId: ctx.listId,
      list: ctx.list,
      task: limited.value,
    });
  }
  return { text: limited.value, important };
}

function mapNotes(task: GraphTodoTask, title: string, ctx: Context): string | undefined {
  const content = task.body?.content ?? '';
  let notes: string;
  if (task.body?.contentType?.toLowerCase() === 'html') {
    const converted = htmlToText(content);
    notes = converted.text;
    if (converted.formattingLost) {
      ctx.report.push({
        kind: 'formatting_lost',
        listId: ctx.listId,
        list: ctx.list,
        task: title,
      });
    }
  } else {
    notes = content.replace(/\r\n?/g, '\n').trim();
  }
  if (notes === '') return undefined;
  const limited = truncateAtCodePoint(notes, MAX_NOTES_LENGTH);
  if (limited.truncated) {
    ctx.report.push({
      kind: 'truncated_notes',
      listId: ctx.listId,
      list: ctx.list,
      task: title,
    });
  }
  return limited.value;
}

function mapDue(task: GraphTodoTask, title: string, ctx: Context): string | undefined {
  const dateTime = task.dueDateTime?.dateTime;
  if (!dateTime) return undefined;
  const ymd = ymdFromDue(dateTime);
  const entry = { listId: ctx.listId, list: ctx.list, task: title, detail: dateTime };
  if (ymd === null) {
    ctx.report.push({ ...entry, kind: 'invalid_due' });
    return undefined;
  }
  if (!MIDNIGHT.test(dateTime)) ctx.report.push({ ...entry, kind: 'time_lost' });
  return ymd;
}

function reportDroppedFields(task: GraphTodoTask, title: string, ctx: Context): void {
  const dropped: string[] = [];
  if (task.isReminderOn === true || task.reminderDateTime) dropped.push('reminder');
  if (task.recurrence) dropped.push('recurrence');
  if (task.categories && task.categories.length > 0) dropped.push('categories');
  if (task.hasAttachments === true) dropped.push('attachments');
  if (task.linkedResources && task.linkedResources.length > 0) dropped.push('linkedResources');
  for (const detail of dropped) {
    ctx.report.push({
      kind: 'field_dropped',
      listId: ctx.listId,
      list: ctx.list,
      task: title,
      detail,
    });
  }
}

function mapStep(item: GraphChecklistItem, ctx: Context): PlannedTask {
  const title = mapTitle(item.displayName, false, ctx);
  return {
    sourceId: item.id ?? title.text,
    text: title.text,
    important: false,
    completed: item.isChecked === true,
    children: [],
  };
}

function mapTask(task: GraphTodoTask, ctx: Context): PlannedTask {
  const title = mapTitle(task.title, task.importance?.toLowerCase() === 'high', ctx);
  const entry = { listId: ctx.listId, list: ctx.list, task: title.text };
  const completed = task.status === 'completed';
  if (completed) ctx.report.push({ ...entry, kind: 'completed_date_dropped' });
  else if (task.status && task.status !== 'notStarted') {
    ctx.report.push({ ...entry, kind: 'status_changed', detail: task.status });
  }
  const planned: PlannedTask = {
    sourceId: task.id,
    text: title.text,
    important: title.important,
    completed,
    children: (task.checklistItems ?? []).map((item) => mapStep(item, ctx)),
  };
  const notes = mapNotes(task, title.text, ctx);
  if (notes !== undefined) planned.notes = notes;
  const due = mapDue(task, title.text, ctx);
  if (due !== undefined) planned.due = due;
  reportDroppedFields(task, title.text, ctx);
  return planned;
}

function mapList(list: GraphTodoList, tasks: readonly GraphTodoTask[], report: ReportEntry[]) {
  let name = sanitizeListName(list.displayName ?? '');
  if (name === '') {
    name = UNTITLED;
    report.push({ kind: 'untitled', listId: list.id, list: name });
  }
  const limited = truncateAtCodePoint(name, MAX_LIST_NAME_LENGTH);
  if (limited.truncated)
    report.push({ kind: 'truncated_title', listId: list.id, list: limited.value });
  const ctx: Context = { listId: list.id, list: limited.value, report };
  const planned: PlannedList = {
    sourceId: list.id,
    name: limited.value,
    imported: true,
    tasks: tasks.map((task) => mapTask(task, ctx)),
  };
  if (list.wellknownListName === 'flaggedEmails') planned.skipByDefault = true;
  return planned;
}

/** Maps what was read from Microsoft To Do to an import plan, recording every loss of fidelity. */
export function mapGraphToPlan(
  data: readonly GraphListWithTasks[],
  unreadable: readonly ReportEntry[] = [],
): ImportPlan {
  const report: ReportEntry[] = [...unreadable];
  const lists = data.map(({ list, tasks }) => mapList(list, tasks, report));
  if (data.some(({ tasks }) => tasks.length > 0)) {
    report.push({ kind: 'field_dropped', detail: 'createdDateTime' });
  }
  return { source: 'microsoft', lists, report };
}
