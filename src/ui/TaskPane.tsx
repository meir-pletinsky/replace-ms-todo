import {
  Button,
  Checkbox,
  Input,
  MessageBar,
  MessageBarActions,
  MessageBarBody,
  Select,
  Spinner,
  makeStyles,
  tokens,
} from '@fluentui/react-components';
import { useEffect, useMemo, useState, type DragEvent } from 'react';
import type { RepoSnapshot } from '../data/repository';
import { getMoveActions } from '../domain/moveRules';
import { reorderTarget } from '../domain/reorder';
import { SORT_OPTIONS, type AllGrouping, type ViewSort } from '../domain/selectors';
import { todayYmd } from '../domain/dates';
import type { TaskRecord } from '../domain/types';
import { useI18n } from '../i18n';
import type { Actions } from './actions';
import { AppIcon } from './icons';
import { TaskRow, type DragBindings, type DropIndicator } from './TaskRow';
import {
  buildViewModel,
  siblingTasks,
  type RowModel,
  type SectionHeading,
  type SectionModel,
  type View,
} from './viewModel';

export interface Selection {
  listId: string;
  taskId: string;
}

export interface PaneState {
  view: View;
  sort: ViewSort;
  grouping: AllGrouping;
  query: string;
  includeCompleted: boolean;
}

export interface TaskPaneProps {
  snapshot: RepoSnapshot;
  state: PaneState;
  selected: Selection | null;
  actions: Actions;
  narrow: boolean;
  onOpenNav: () => void;
  onOpen: (task: TaskRecord) => void;
  onChange: (patch: Partial<PaneState>) => void;
  onRetryList: (listId: string) => void;
}

const useStyles = makeStyles({
  pane: {
    display: 'grid',
    gridTemplateRows: 'auto auto auto 1fr',
    alignContent: 'start',
    boxSizing: 'border-box',
    width: '100%',
    maxWidth: '1000px',
    marginInline: 'auto',
    minWidth: 0,
    padding: tokens.spacingHorizontalL,
    gap: tokens.spacingVerticalM,
  },
  header: { display: 'flex', alignItems: 'center', gap: tokens.spacingHorizontalS },
  title: { margin: 0, fontSize: tokens.fontSizeHero700, fontWeight: tokens.fontWeightSemibold },
  toolbar: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: tokens.spacingHorizontalM,
  },
  search: { flexGrow: 1, minWidth: '160px', maxWidth: '360px' },
  field: { display: 'inline-flex', alignItems: 'center', gap: tokens.spacingHorizontalS },
  add: { display: 'flex', flexWrap: 'wrap', gap: tokens.spacingHorizontalS },
  addInput: { flexGrow: 1, minWidth: '180px' },
  list: { margin: 0, padding: 0 },
  sectionTitle: {
    margin: 0,
    marginBlockStart: tokens.spacingVerticalM,
    fontSize: tokens.fontSizeBase400,
    fontWeight: tokens.fontWeightSemibold,
  },
  muted: { color: tokens.colorNeutralForeground3 },
  completedToggle: { justifyContent: 'flex-start' },
});

function useDebounced<T>(value: T, delay: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

export function TaskPane({
  snapshot,
  state,
  selected,
  actions,
  narrow,
  onOpenNav,
  onOpen,
  onChange,
  onRetryList,
}: TaskPaneProps) {
  const { t, locale, formatDate } = useI18n();
  const styles = useStyles();
  const { view, sort, grouping, query, includeCompleted } = state;
  const debouncedQuery = useDebounced(query, 200);
  const today = todayYmd();
  const [completedOpen, setCompletedOpen] = useState(false);
  const [newText, setNewText] = useState('');
  const [targetList, setTargetList] = useState<string | null>(null);
  const [drag, setDrag] = useState<{
    id: string;
    over: { id: string; placement: 'before' | 'after' } | null;
  } | null>(null);

  const model = useMemo(
    () =>
      buildViewModel({
        view,
        sort,
        grouping,
        query: debouncedQuery,
        includeCompleted,
        tasks: snapshot.tasks,
        lists: snapshot.lists,
        today,
        locale,
      }),
    [
      view,
      sort,
      grouping,
      debouncedQuery,
      includeCompleted,
      snapshot.tasks,
      snapshot.lists,
      today,
      locale,
    ],
  );

  const listTitle = (listId: string) =>
    snapshot.lists.find((list) => list.id === listId)?.title ?? '';

  const heading = (value: SectionHeading, count: number): string | null => {
    switch (value.type) {
      case 'none':
        return null;
      case 'list':
        return listTitle(value.listId);
      case 'date':
        return value.ymd ? formatDate(value.ymd, 'long') : t('all.noDate');
      case 'bucket':
        return t(`planned.${value.bucket}`);
      case 'completed':
        return t('list.completedSection', { count });
    }
  };

  const viewTitle = (() => {
    switch (view.kind) {
      case 'all':
        return t('nav.all');
      case 'important':
        return t('nav.important');
      case 'planned':
        return t('nav.planned');
      case 'completed':
        return t('nav.completed');
      case 'list':
        return listTitle(view.listId);
    }
  })();

  const activeListId = view.kind === 'list' ? view.listId : undefined;
  const listFailed = activeListId !== undefined && snapshot.listStatus[activeListId] === 'failed';
  const listLoading = activeListId !== undefined && snapshot.listStatus[activeListId] === 'loading';
  const canAdd = !model.searching && view.kind !== 'completed' && snapshot.lists.length > 0;
  const addTarget =
    activeListId ??
    (snapshot.lists.some((l) => l.id === targetList) ? targetList : null) ??
    snapshot.lists[0]?.id;

  const submitNew = async () => {
    const text = newText.trim();
    if (!text || !addTarget) return;
    const ok = await actions.addTask(addTarget, {
      text,
      ...(view.kind === 'important' ? { important: true } : {}),
      ...(view.kind === 'planned' ? { due: today } : {}),
    });
    if (ok) setNewText('');
  };

  const bindings = (section: SectionModel, row: RowModel): DragBindings | undefined => {
    if (!model.reorderable || section.key !== 'active') return undefined;
    const siblings = siblingTasks(section, row);
    const draggedRow = drag ? section.rows.find((other) => other.task.id === drag.id) : undefined;
    const sameGroup = draggedRow !== undefined && draggedRow.treeParent === row.treeParent;
    const placementOf = (event: DragEvent<HTMLElement>) => {
      const rect = event.currentTarget.getBoundingClientRect();
      return event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
    };
    const indicator: DropIndicator =
      drag?.over?.id === row.task.id && sameGroup ? drag.over.placement : null;
    return {
      indicator,
      dragging: drag?.id === row.task.id,
      onDragStart: (event) => {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', row.task.id);
        setDrag({ id: row.task.id, over: null });
      },
      onDragOver: (event) => {
        if (!drag || !sameGroup || drag.id === row.task.id) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        const placement = placementOf(event);
        if (drag.over?.id !== row.task.id || drag.over.placement !== placement) {
          setDrag({ id: drag.id, over: { id: row.task.id, placement } });
        }
      },
      onDrop: (event) => {
        event.preventDefault();
        if (!drag || !draggedRow || !sameGroup) return;
        const target = reorderTarget(siblings, drag.id, row.task.id, placementOf(event));
        setDrag(null);
        if (target) void actions.move(draggedRow.task, target);
      },
      onDragEnd: () => setDrag(null),
    };
  };

  const renderRows = (section: SectionModel) =>
    section.rows.map((row) => {
      const tree = model.reorderable && section.key === 'active';
      const siblings = tree ? siblingTasks(section, row) : [row.task];
      return (
        <TaskRow
          key={`${row.task.listId}/${row.task.id}`}
          row={row}
          today={today}
          lists={snapshot.lists}
          selected={selected?.listId === row.task.listId && selected.taskId === row.task.id}
          reorderable={tree}
          getMoveActions={() =>
            getMoveActions(
              row.task,
              siblings,
              snapshot.tasks.filter((task) => task.listId === row.task.listId),
            )
          }
          actions={actions}
          onOpen={onOpen}
          drag={bindings(section, row)}
        />
      );
    });

  const emptyKey = model.searching
    ? 'empty.search'
    : snapshot.lists.length === 0
      ? 'empty.noLists'
      : (`empty.${view.kind}` as const);

  return (
    <main className={styles.pane} aria-label={t('view.tasks')}>
      <div className={styles.header}>
        {narrow ? (
          <Button
            appearance="subtle"
            icon={<AppIcon name="menu" />}
            aria-label={t('nav.open')}
            onClick={onOpenNav}
          />
        ) : null}
        <h1 className={styles.title} dir="auto">
          {viewTitle}
        </h1>
      </div>

      <div className={styles.toolbar} role="search">
        <Input
          className={styles.search}
          type="search"
          dir="auto"
          value={query}
          placeholder={t('search.placeholder')}
          aria-label={t('search.label')}
          contentBefore={<AppIcon name="search" />}
          contentAfter={
            query ? (
              <Button
                appearance="transparent"
                size="small"
                icon={<AppIcon name="close" />}
                aria-label={t('search.clear')}
                onClick={() => onChange({ query: '' })}
              />
            ) : undefined
          }
          onChange={(_, data) => onChange({ query: data.value })}
        />
        <Checkbox
          checked={includeCompleted}
          label={t('search.includeCompleted')}
          onChange={(_, data) => onChange({ includeCompleted: data.checked === true })}
        />
        <label className={styles.field}>
          <span className={styles.muted}>{t('sort.label')}</span>
          <Select
            value={sort}
            onChange={(_, data) => onChange({ sort: data.value as ViewSort })}
            aria-label={t('sort.label')}
          >
            {SORT_OPTIONS.map((option) => (
              <option key={option} value={option}>
                {t(`sort.${option}`)}
              </option>
            ))}
          </Select>
        </label>
        {view.kind === 'all' && !model.searching ? (
          <label className={styles.field}>
            <span className={styles.muted}>{t('all.groupBy')}</span>
            <Select
              value={grouping}
              onChange={(_, data) => onChange({ grouping: data.value as AllGrouping })}
              aria-label={t('all.groupBy')}
            >
              <option value="list">{t('all.group.list')}</option>
              <option value="date">{t('all.group.date')}</option>
            </Select>
          </label>
        ) : null}
      </div>

      <div>
        {model.searching ? (
          <p role="status" className={styles.muted}>
            {t('search.results', { count: model.total })}
            {snapshot.complete ? '' : ` ${t('search.loading')}`}
          </p>
        ) : null}
        {!snapshot.loaded ? (
          <Spinner label={t('view.loading')} />
        ) : listLoading ? (
          <Spinner label={t('common.loading')} />
        ) : null}
        {snapshot.loaded && !snapshot.complete && !model.searching ? (
          <p className={styles.muted}>{t('view.incomplete')}</p>
        ) : null}
        {listFailed && activeListId ? (
          <MessageBar intent="error">
            <MessageBarBody>{t('view.listFailed')}</MessageBarBody>
            <MessageBarActions>
              <Button onClick={() => onRetryList(activeListId)}>{t('common.retry')}</Button>
            </MessageBarActions>
          </MessageBar>
        ) : null}
        {canAdd ? (
          <div className={styles.add}>
            <Input
              className={styles.addInput}
              dir="auto"
              value={newText}
              placeholder={t('task.add.placeholder')}
              aria-label={t('task.add.label')}
              onChange={(_, data) => setNewText(data.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  void submitNew();
                }
              }}
            />
            {activeListId === undefined ? (
              <Select
                aria-label={t('task.add.list')}
                value={addTarget ?? ''}
                onChange={(_, data) => setTargetList(data.value)}
              >
                {snapshot.lists.map((list) => (
                  <option key={list.id} value={list.id}>
                    {list.title}
                  </option>
                ))}
              </Select>
            ) : null}
            <Button
              appearance="primary"
              disabled={newText.trim().length === 0}
              onClick={() => void submitNew()}
            >
              {t('task.add.button')}
            </Button>
          </div>
        ) : null}
        {view.kind === 'list' && !model.searching && sort !== 'manual' ? (
          <p className={styles.muted}>{t('sort.dragDisabled')}</p>
        ) : null}
      </div>

      <div>
        {snapshot.loaded && !listFailed && !listLoading && model.total === 0 ? (
          <p className={styles.muted}>{t(emptyKey)}</p>
        ) : null}
        {model.sections.map((section) => {
          const text = heading(section.heading, section.count);
          const collapsed = section.collapsible && !completedOpen;
          return (
            <section key={section.key} aria-label={text ?? undefined}>
              {section.collapsible ? (
                <Button
                  appearance="transparent"
                  className={styles.completedToggle}
                  aria-expanded={!collapsed}
                  icon={<AppIcon name={collapsed ? 'chevronRight' : 'chevronDown'} />}
                  onClick={() => setCompletedOpen((open) => !open)}
                >
                  {text}
                </Button>
              ) : text ? (
                <h2 className={styles.sectionTitle} dir="auto">
                  {text}
                </h2>
              ) : null}
              {collapsed ? null : <ul className={styles.list}>{renderRows(section)}</ul>}
            </section>
          );
        })}
      </div>
    </main>
  );
}
