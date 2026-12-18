import {
  Button,
  Checkbox,
  Input,
  makeStyles,
  mergeClasses,
  tokens,
} from '@fluentui/react-components';
import { useRef, useState, type DragEvent } from 'react';
import { compareYmd, deadlineToYmd, ymdFromDue } from '../domain/dates';
import type { MoveActions } from '../domain/moveRules';
import { canStarTitle, isImportantTitle } from '../domain/title';
import type { TaskList, TaskRecord } from '../domain/types';
import { useI18n } from '../i18n';
import type { Actions } from './actions';
import { AppIcon } from './icons';
import { MoveMenu } from './MoveMenu';
import { displayTitle, type RowModel } from './viewModel';

export type DropIndicator = 'before' | 'after' | null;

export interface DragBindings {
  indicator: DropIndicator;
  dragging: boolean;
  onDragStart: (event: DragEvent<HTMLElement>) => void;
  onDragOver: (event: DragEvent<HTMLElement>) => void;
  onDrop: (event: DragEvent<HTMLElement>) => void;
  onDragEnd: () => void;
}

export interface TaskRowProps {
  row: RowModel;
  today: string;
  lists: readonly TaskList[];
  selected: boolean;
  reorderable: boolean;
  getMoveActions: () => MoveActions;
  actions: Actions;
  onOpen: (task: TaskRecord) => void;
  drag?: DragBindings | undefined;
}

const useStyles = makeStyles({
  item: {
    listStyle: 'none',
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
    borderTop: '2px solid transparent',
    boxSizing: 'border-box',
  },
  selected: { backgroundColor: tokens.colorNeutralBackground1Selected },
  dragging: { opacity: 0.5 },
  before: { borderTopColor: tokens.colorBrandStroke1 },
  after: { boxShadow: `inset 0 -2px 0 ${tokens.colorBrandStroke1}` },
  row: {
    display: 'flex',
    alignItems: 'center',
    gap: tokens.spacingHorizontalXS,
    minHeight: '48px',
    paddingInline: tokens.spacingHorizontalS,
  },
  handle: {
    color: tokens.colorNeutralForeground3,
    cursor: 'grab',
    display: 'inline-flex',
    alignItems: 'center',
  },
  main: { flexGrow: 1, minWidth: 0, display: 'grid' },
  titleButton: {
    backgroundColor: 'transparent',
    border: 'none',
    color: 'inherit',
    fontFamily: 'inherit',
    fontSize: 'inherit',
    textAlign: 'start',
    cursor: 'pointer',
    boxSizing: 'border-box',
    paddingBlock: tokens.spacingVerticalXS,
    overflowWrap: 'anywhere',
    ':focus-visible': { outline: `2px solid ${tokens.colorStrokeFocus2}` },
  },
  done: { textDecorationLine: 'line-through', color: tokens.colorNeutralForeground3 },
  meta: {
    display: 'flex',
    flexWrap: 'wrap',
    columnGap: tokens.spacingHorizontalM,
    fontSize: tokens.fontSizeBase200,
    color: tokens.colorNeutralForeground3,
  },
  overdue: { color: tokens.colorPaletteRedForeground1 },
  touch: {
    '@media (pointer: coarse)': { minWidth: '44px', minHeight: '44px' },
  },
});

export function TaskRow({
  row,
  today,
  lists,
  selected,
  reorderable,
  getMoveActions,
  actions,
  onOpen,
  drag,
}: TaskRowProps) {
  const { t, formatDate } = useI18n();
  const styles = useStyles();
  const { task } = row;
  const text = displayTitle(task);
  const label = text || t('common.untitled');
  const important = isImportantTitle(task.title);
  const completed = task.status === 'completed';
  const starDisabled = !important && !canStarTitle(task.title);

  const dueYmd = ymdFromDue(task.due);
  const overdue = !completed && dueYmd !== null && compareYmd(dueYmd, today) < 0;
  const deadlineYmd = deadlineToYmd(task.deadline);

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(text);
  const finished = useRef(false);

  const startEditing = () => {
    finished.current = false;
    setDraft(text);
    setEditing(true);
  };
  const finishEditing = (commit: boolean) => {
    if (finished.current) return;
    finished.current = true;
    setEditing(false);
    if (commit && draft.trim() !== text.trim()) void actions.rename(task, draft);
  };

  return (
    <li
      className={mergeClasses(
        styles.item,
        selected && styles.selected,
        drag?.dragging && styles.dragging,
        drag?.indicator === 'before' && styles.before,
        drag?.indicator === 'after' && styles.after,
      )}
      style={{ paddingInlineStart: `${row.depth * 28}px` }}
      aria-current={selected ? 'true' : undefined}
      draggable={drag ? true : undefined}
      onDragStart={drag?.onDragStart}
      onDragOver={drag?.onDragOver}
      onDrop={drag?.onDrop}
      onDragEnd={drag?.onDragEnd}
      data-task-id={task.id}
    >
      <div className={styles.row}>
        {drag ? (
          <span
            className={styles.handle}
            aria-hidden="true"
            title={t('task.drag', { title: label })}
          >
            <AppIcon name="drag" />
          </span>
        ) : null}
        <Checkbox
          checked={completed}
          aria-label={t(completed ? 'task.reopen' : 'task.complete', { title: label })}
          onChange={() => void actions.toggleCompleted(task)}
        />
        <div className={styles.main}>
          {editing ? (
            <Input
              value={draft}
              dir="auto"
              autoFocus
              aria-label={t('task.titleEdit', { title: label })}
              onChange={(_, data) => setDraft(data.value)}
              onBlur={() => finishEditing(true)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  finishEditing(true);
                } else if (event.key === 'Escape') {
                  event.preventDefault();
                  finishEditing(false);
                }
              }}
            />
          ) : (
            <button
              type="button"
              className={mergeClasses(styles.titleButton, completed && styles.done)}
              aria-label={t('task.open', { title: label })}
              onClick={() => onOpen(task)}
              onDoubleClick={startEditing}
              onKeyDown={(event) => {
                if (event.key === 'F2') {
                  event.preventDefault();
                  startEditing();
                }
              }}
            >
              <span dir="auto">{label}</span>
            </button>
          )}
          <div className={styles.meta}>
            {row.parentTitle !== undefined ? (
              <span dir="auto">{t('task.subtaskOf', { parent: row.parentTitle })}</span>
            ) : null}
            {row.listTitle !== undefined ? (
              <span dir="auto">{t('task.inList', { list: row.listTitle })}</span>
            ) : null}
            {row.progress ? (
              <span>
                {t('task.subtasks', {
                  count: row.progress.total,
                  done: row.progress.done,
                  total: row.progress.total,
                })}
              </span>
            ) : null}
            {dueYmd ? (
              <span className={overdue ? styles.overdue : undefined}>
                {t(overdue ? 'task.overdue' : 'task.due', { date: formatDate(dueYmd) })}
              </span>
            ) : null}
            {deadlineYmd ? (
              <span>{t('task.deadline', { date: formatDate(deadlineYmd) })}</span>
            ) : null}
          </div>
        </div>
        <Button
          className={styles.touch}
          appearance="subtle"
          disabledFocusable={starDisabled}
          icon={<AppIcon name={important ? 'starFilled' : 'star'} />}
          aria-label={
            starDisabled
              ? t('task.star.disabledEmpty')
              : t(important ? 'task.unstar' : 'task.star', { title: label })
          }
          onClick={() => {
            if (!starDisabled) void actions.toggleStar(task);
          }}
        />
        <MoveMenu
          task={task}
          lists={lists}
          reorderable={reorderable}
          getActions={getMoveActions}
          onMove={(target) => void actions.move(task, target)}
          onMoveToList={(listId) => void actions.moveToList(task, listId)}
        />
      </div>
    </li>
  );
}
