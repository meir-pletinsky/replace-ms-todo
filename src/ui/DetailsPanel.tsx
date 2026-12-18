import {
  Button,
  Checkbox,
  Field,
  Input,
  Select,
  Textarea,
  MessageBar,
  MessageBarBody,
  makeStyles,
  tokens,
} from '@fluentui/react-components';
import { useState } from 'react';
import { deadlineToYmd, ymdFromDue } from '../domain/dates';
import { isAssigned, isRepeating } from '../domain/moveRules';
import { canStarTitle, isImportantTitle, validateNotes } from '../domain/title';
import { MAX_NOTES_LENGTH, type TaskList, type TaskRecord } from '../domain/types';
import { useI18n } from '../i18n';
import type { Actions } from './actions';
import { ConfirmDialog } from './dialogs';
import { AppIcon } from './icons';
import { displayTitle } from './viewModel';

export interface DetailsPanelProps {
  task: TaskRecord;
  subtasks: readonly TaskRecord[];
  lists: readonly TaskList[];
  actions: Actions;
  onClose: () => void;
  onSelectSubtask: (task: TaskRecord) => void;
}

const useStyles = makeStyles({
  panel: {
    display: 'grid',
    alignContent: 'start',
    gap: tokens.spacingVerticalM,
    padding: tokens.spacingHorizontalL,
    boxSizing: 'border-box',
    overflowY: 'auto',
    minWidth: 0,
  },
  header: { display: 'flex', alignItems: 'center', justifyContent: 'space-between' },
  heading: { margin: 0, fontSize: tokens.fontSizeBase400, fontWeight: tokens.fontWeightSemibold },
  titleRow: { display: 'flex', alignItems: 'center', gap: tokens.spacingHorizontalXS },
  titleInput: { flexGrow: 1 },
  dateRow: { display: 'flex', alignItems: 'center', gap: tokens.spacingHorizontalS },
  subtaskList: { margin: 0, padding: 0, display: 'grid', gap: tokens.spacingVerticalXXS },
  subtask: {
    listStyle: 'none',
    display: 'flex',
    alignItems: 'center',
    gap: tokens.spacingHorizontalXS,
  },
  link: {
    backgroundColor: 'transparent',
    border: 'none',
    color: tokens.colorBrandForegroundLink,
    cursor: 'pointer',
    fontFamily: 'inherit',
    fontSize: 'inherit',
    textAlign: 'start',
    padding: 0,
  },
  done: { textDecorationLine: 'line-through', color: tokens.colorNeutralForeground3 },
  add: { display: 'flex', gap: tokens.spacingHorizontalS },
  grow: { flexGrow: 1 },
});

export function DetailsPanel({
  task,
  subtasks: children,
  lists,
  actions,
  onClose,
  onSelectSubtask,
}: DetailsPanelProps) {
  const { t, formatDate } = useI18n();
  const styles = useStyles();
  const text = displayTitle(task);
  const important = isImportantTitle(task.title);
  const starDisabled = !important && !canStarTitle(task.title);
  const completed = task.status === 'completed';
  const assigned = isAssigned(task);
  const repeating = isRepeating(task);
  const dueYmd = ymdFromDue(task.due) ?? '';
  const deadlineYmd = deadlineToYmd(task.deadline);

  // A draft exists only while a field is being edited; otherwise the field mirrors the task.
  const [titleDraft, setTitleDraft] = useState<string | null>(null);
  const [notesDraft, setNotesDraft] = useState<string | null>(null);
  const [subtaskText, setSubtaskText] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);

  const notes = task.notes ?? '';
  const notesValue = notesDraft ?? notes;
  const notesTooLong = validateNotes(notesValue) !== null;

  const commitTitle = () => {
    if (titleDraft === null) return;
    const next = titleDraft;
    setTitleDraft(null);
    if (next.trim() !== text.trim()) void actions.rename(task, next);
  };
  const commitNotes = () => {
    if (notesDraft === null || notesTooLong) return;
    const next = notesDraft;
    setNotesDraft(null);
    if (next !== notes) void actions.setNotes(task, next);
  };
  const addSubtask = async () => {
    const value = subtaskText.trim();
    if (!value) return;
    const last = children[children.length - 1];
    const ok = await actions.addTask(task.listId, {
      text: value,
      parent: task.id,
      ...(last ? { previous: last.id } : {}),
    });
    if (ok) setSubtaskText('');
  };

  return (
    <aside className={styles.panel} aria-label={t('details.label')}>
      <div className={styles.header}>
        <h2 className={styles.heading}>{t('details.label')}</h2>
        <Button
          appearance="subtle"
          icon={<AppIcon name="close" />}
          aria-label={t('details.close')}
          onClick={onClose}
        />
      </div>

      {assigned ? (
        <MessageBar intent="info">
          <MessageBarBody>{t('details.restricted.assigned')}</MessageBarBody>
        </MessageBar>
      ) : null}
      {repeating ? (
        <MessageBar intent="info">
          <MessageBarBody>{t('details.restricted.repeating')}</MessageBarBody>
        </MessageBar>
      ) : null}

      <div className={styles.titleRow}>
        <Input
          className={styles.titleInput}
          dir="auto"
          aria-label={t('details.title')}
          value={titleDraft ?? text}
          onFocus={() => setTitleDraft((draft) => draft ?? text)}
          onChange={(_, data) => setTitleDraft(data.value)}
          onBlur={commitTitle}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              commitTitle();
            } else if (event.key === 'Escape') {
              event.preventDefault();
              setTitleDraft(null);
            }
          }}
        />
        <Button
          appearance="subtle"
          disabledFocusable={starDisabled}
          icon={<AppIcon name={important ? 'starFilled' : 'star'} />}
          aria-label={
            starDisabled
              ? t('task.star.disabledEmpty')
              : t(important ? 'task.unstar' : 'task.star', { title: text || t('common.untitled') })
          }
          onClick={() => {
            if (!starDisabled) void actions.toggleStar(task);
          }}
        />
      </div>

      <Checkbox
        checked={completed}
        label={t('details.completed')}
        onChange={() => void actions.toggleCompleted(task)}
      />

      <Field label={t('details.due')}>
        <div className={styles.dateRow}>
          <Input
            className={styles.grow}
            type="date"
            value={dueYmd}
            onChange={(_, data) => {
              if (data.value) void actions.setDue(task, data.value);
            }}
          />
          <Button disabled={!dueYmd} onClick={() => void actions.setDue(task, null)}>
            {t('details.due.clear')}
          </Button>
        </div>
      </Field>

      {deadlineYmd ? (
        <Field label={t('details.deadline')}>
          <Input readOnly value={formatDate(deadlineYmd)} />
        </Field>
      ) : null}

      <Field
        label={t('details.notes')}
        hint={t('details.notes.counter', { count: notesValue.length, max: MAX_NOTES_LENGTH })}
        validationState={notesTooLong ? 'error' : 'none'}
        validationMessage={
          notesTooLong ? t('error.notesTooLong', { max: MAX_NOTES_LENGTH }) : undefined
        }
      >
        <Textarea
          dir="auto"
          rows={5}
          resize="vertical"
          disabled={assigned}
          value={notesValue}
          onFocus={() => setNotesDraft((draft) => draft ?? notes)}
          onChange={(_, data) => setNotesDraft(data.value)}
          onBlur={commitNotes}
        />
      </Field>
      {assigned ? <p>{t('details.notes.unavailable')}</p> : null}

      {task.parent === undefined ? (
        <section aria-label={t('details.subtasks')}>
          <h3 className={styles.heading}>{t('details.subtasks')}</h3>
          {children.length === 0 ? (
            <p>{t('details.subtask.none')}</p>
          ) : (
            <ul className={styles.subtaskList}>
              {children.map((child) => {
                const childText = displayTitle(child) || t('common.untitled');
                const childDone = child.status === 'completed';
                return (
                  <li key={child.id} className={styles.subtask}>
                    <Checkbox
                      checked={childDone}
                      aria-label={t(childDone ? 'task.reopen' : 'task.complete', {
                        title: childText,
                      })}
                      onChange={() => void actions.toggleCompleted(child)}
                    />
                    <button
                      type="button"
                      className={`${styles.link} ${childDone ? styles.done : ''}`}
                      onClick={() => onSelectSubtask(child)}
                    >
                      <span dir="auto">{childText}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          <div className={styles.add}>
            <Input
              className={styles.grow}
              dir="auto"
              aria-label={t('details.subtask.add')}
              placeholder={t('details.subtask.add')}
              value={subtaskText}
              onChange={(_, data) => setSubtaskText(data.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  void addSubtask();
                }
              }}
            />
            <Button disabled={subtaskText.trim().length === 0} onClick={() => void addSubtask()}>
              {t('details.subtask.addButton')}
            </Button>
          </div>
        </section>
      ) : null}

      <Field label={t('details.list')}>
        <Select
          value={task.listId}
          disabled={assigned || repeating}
          onChange={(_, data) => {
            if (data.value !== task.listId) void actions.moveToList(task, data.value);
          }}
        >
          {lists.map((list) => (
            <option key={list.id} value={list.id}>
              {list.title}
            </option>
          ))}
        </Select>
      </Field>

      <Button icon={<AppIcon name="remove" />} onClick={() => setConfirmDelete(true)}>
        {t('details.delete')}
      </Button>
      <ConfirmDialog
        open={confirmDelete}
        title={t('details.delete.title')}
        confirmLabel={t('common.delete')}
        onCancel={() => setConfirmDelete(false)}
        onConfirm={() => {
          setConfirmDelete(false);
          void actions.remove(task);
        }}
      >
        <p>{t('details.delete.body', { title: text || t('common.untitled') })}</p>
        {children.length > 0 ? (
          <p>{t('details.delete.cascade', { count: children.length })}</p>
        ) : null}
      </ConfirmDialog>
    </aside>
  );
}
