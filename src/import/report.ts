import { toCsv } from './csv';
import type { ImportPlan } from './plan';

/** Everything the importers and the runner want the user to know about (spec §9.2). */
export type ReportKind =
  | 'truncated_title'
  | 'truncated_notes'
  | 'untitled'
  | 'formatting_lost'
  | 'completed_date_dropped'
  | 'status_changed'
  | 'time_lost'
  | 'invalid_due'
  | 'field_dropped'
  | 'nested_flattened'
  | 'missing_parent'
  | 'list_skipped'
  | 'task_skipped'
  | 'duplicate_skipped'
  | 'list_unreadable'
  | 'list_failed'
  | 'task_failed'
  | 'task_unconfirmed';

export interface ReportEntry {
  kind: ReportKind;
  /** Source list id, used to drop entries of lists the user chose to skip. */
  listId?: string;
  list?: string;
  task?: string;
  detail?: string;
}

const FAILURE_KINDS: ReadonlySet<ReportKind> = new Set([
  'list_failed',
  'task_failed',
  'task_unconfirmed',
]);

export function isFailure(entry: ReportEntry): boolean {
  return FAILURE_KINDS.has(entry.kind);
}

export function summarizeReport(entries: readonly ReportEntry[]): Map<ReportKind, number> {
  const summary = new Map<ReportKind, number>();
  for (const entry of entries) summary.set(entry.kind, (summary.get(entry.kind) ?? 0) + 1);
  return summary;
}

export interface ImportReport {
  format: 'alttodo-import-report';
  version: 1;
  source: 'microsoft' | 'file';
  generatedAt: string;
  created: { lists: number; tasks: number };
  entries: ReportEntry[];
}

export function reportToJson(report: ImportReport): string {
  return `${JSON.stringify(report, null, 2)}\n`;
}

export function reportToCsv(report: ImportReport): string {
  return toCsv(
    ['kind', 'list', 'task', 'detail'],
    report.entries.map((entry) => [entry.kind, entry.list, entry.task, entry.detail]),
  );
}

/**
 * The downloadable report: fidelity notes from mapping (only for lists that were actually
 * imported) followed by what happened while creating them.
 */
export function buildImportReport(
  plan: ImportPlan,
  importedListIds: ReadonlySet<string>,
  outcome: { createdLists: number; createdTasks: number; entries: readonly ReportEntry[] },
  now: Date = new Date(),
): ImportReport {
  const notes = plan.report.filter(
    (entry) => entry.listId === undefined || importedListIds.has(entry.listId),
  );
  return {
    format: 'alttodo-import-report',
    version: 1,
    source: plan.source,
    generatedAt: now.toISOString(),
    created: { lists: outcome.createdLists, tasks: outcome.createdTasks },
    entries: [...notes, ...outcome.entries],
  };
}
