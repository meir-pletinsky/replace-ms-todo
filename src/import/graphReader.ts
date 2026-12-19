import { normalizeUserText } from '../domain/title';
import { isGraphError, type GraphClient, type GraphError } from './graphClient';
import type { GraphListWithTasks } from './graphTypes';
import { UNTITLED } from './plan';
import type { ReportEntry } from './report';

/**
 * A problem confined to one list. Anything else (expired sign-in, throttling, no network,
 * the user cancelling) would hit every list, so it still stops the whole read.
 */
const PER_LIST_KINDS: ReadonlySet<GraphError['kind']> = new Set([
  'forbidden',
  'not_found',
  'bad_request',
  'server',
  'invalid_response',
]);

export interface MicrosoftRead {
  data: GraphListWithTasks[];
  /** One `list_unreadable` entry for each list whose tasks could not be read. */
  unreadable: ReportEntry[];
}

/**
 * Reads every list with its tasks. A list that Microsoft refuses to return is recorded rather than
 * aborting the import of the others, so the user can see which list was left out and why.
 */
export async function readMicrosoftLists(
  client: Pick<GraphClient, 'getLists' | 'getTasks'>,
  signal?: AbortSignal,
  onProgress?: (done: number, total: number) => void,
): Promise<MicrosoftRead> {
  const lists = await client.getLists(signal);
  const data: GraphListWithTasks[] = [];
  const unreadable: ReportEntry[] = [];
  let firstFailure: GraphError | undefined;
  for (const list of lists) {
    onProgress?.(data.length + unreadable.length, lists.length);
    try {
      data.push({ list, tasks: await client.getTasks(list.id, signal) });
    } catch (failure) {
      if (!isGraphError(failure) || !PER_LIST_KINDS.has(failure.kind)) throw failure;
      firstFailure ??= failure;
      unreadable.push({
        kind: 'list_unreadable',
        list: normalizeUserText(list.displayName ?? '') || UNTITLED,
        detail: failure.message,
      });
    }
  }
  // Nothing readable at all means the problem is not one list: report it as the real error.
  if (firstFailure && data.length === 0) throw firstFailure;
  return { data, unreadable };
}
