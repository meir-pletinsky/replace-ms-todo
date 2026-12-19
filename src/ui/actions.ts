import { useMemo } from 'react';
import type { NewTaskInput, TaskRepository } from '../data/repository';
import type { MoveTarget } from '../domain/moveRules';
import { isImportantTitle } from '../domain/title';
import type { ListView, TaskRecord } from '../domain/types';
import { useI18n } from '../i18n';
import { useAnnouncer } from './announcer';
import { displayTitle } from './viewModel';

/** Every user action on the data layer, wrapped so success is announced and failure is shown. */
export function useActions(repo: TaskRepository) {
  const { t } = useI18n();
  const { run } = useAnnouncer();
  return useMemo(() => {
    const title = (task: TaskRecord) => displayTitle(task) || t('common.untitled');
    return {
      toggleCompleted: (task: TaskRecord) => {
        const done = task.status !== 'completed';
        return run(() => repo.setCompleted(task.listId, task.id, done), {
          success: t(done ? 'live.completed' : 'live.reopened', { title: title(task) }),
        });
      },
      toggleStar: (task: TaskRecord) => {
        const important = !isImportantTitle(task.title);
        return run(() => repo.setStar(task.listId, task.id, important), {
          success: t(important ? 'live.starred' : 'live.unstarred', { title: title(task) }),
          context: 'star',
        });
      },
      rename: (task: TaskRecord, text: string) =>
        run(() => repo.renameTask(task.listId, task.id, text), {
          success: t('live.renamed', { title: text.trim() }),
          context: 'title',
        }),
      setNotes: (task: TaskRecord, notes: string) =>
        run(() => repo.setNotes(task.listId, task.id, notes), {
          success: t('live.saved'),
          context: 'notes',
        }),
      setDue: (task: TaskRecord, ymd: string | null) =>
        run(() => repo.setDue(task.listId, task.id, ymd), { success: t('live.saved') }),
      remove: (task: TaskRecord) =>
        run(() => repo.deleteTask(task.listId, task.id), {
          success: t('live.deleted', { title: title(task) }),
        }),
      move: (task: TaskRecord, target: MoveTarget) =>
        run(() => repo.moveTask(task.listId, task.id, target), {
          success: t('live.moved', { title: title(task) }),
        }),
      moveToList: (task: TaskRecord, destinationListId: string) =>
        run(() => repo.moveToList(task.listId, task.id, destinationListId), {
          success: t('live.moved', { title: title(task) }),
        }),
      addTask: (listId: string, input: NewTaskInput) =>
        run(() => repo.createTask(listId, input), {
          success: t('live.added', { title: input.text.trim() }),
          context: 'title',
        }),
      createList: (name: string) =>
        run(() => repo.createList(name), {
          success: t('live.listCreated', { name: name.trim() }),
          context: 'list',
        }),
      renameList: (listId: string, name: string) =>
        run(() => repo.renameList(listId, name), {
          success: t('live.listRenamed', { name: name.trim() }),
          context: 'list',
        }),
      setListImported: (list: ListView, imported: boolean) =>
        run(() => repo.setListImported(list.id, imported), {
          success: t(imported ? 'live.listMarkedImported' : 'live.listUnmarkedImported', {
            name: list.title,
          }),
          context: 'list',
        }),
      deleteList: (listId: string, name: string) =>
        run(() => repo.deleteList(listId), { success: t('live.listDeleted', { name }) }),
      clearCompleted: (listId: string) =>
        run(() => repo.clearCompleted(listId), { success: t('live.cleared') }),
      refresh: () =>
        run(
          async () => {
            const result = await repo.refreshAll();
            if (!result.ok && !result.discarded) throw result.error ?? new Error('refresh failed');
          },
          { success: t('live.refreshed') },
        ),
    };
  }, [repo, run, t]);
}

export type Actions = ReturnType<typeof useActions>;
