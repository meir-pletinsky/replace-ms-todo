import {
  Button,
  DrawerBody,
  MessageBar,
  MessageBarActions,
  MessageBarBody,
  OverlayDrawer,
  makeStyles,
  mergeClasses,
  tokens,
} from '@fluentui/react-components';
import { useCallback, useMemo, useReducer, useState } from 'react';
import type { AuthState } from '../auth/types';
import type { TaskRecord } from '../domain/types';
import { useI18n } from '../i18n';
import type { Services } from '../services';
import { useActions } from './actions';
import { ErrorBanner } from './announcer';
import { DemoBadge } from './controls';
import { DetailsPanel } from './DetailsPanel';
import { AboutDialog, ConfirmDialog, TextPromptDialog } from './dialogs';
import { NARROW_QUERY, useMediaQuery, useRepoSnapshot } from './hooks';
import { ExportDialog } from './import/ExportDialog';
import { ImportWizard } from './import/ImportWizard';
import { Sidebar, type ListDialog } from './Sidebar';
import { TaskPane, type PaneState, type Selection } from './TaskPane';
import type { View } from './viewModel';

interface ShellState extends PaneState {
  selected: Selection | null;
}

type ShellAction =
  | { type: 'view'; view: View }
  | { type: 'pane'; patch: Partial<PaneState> }
  | { type: 'select'; selected: Selection | null };

// None of this is persisted: a reload always starts from the same initial state.
const INITIAL: ShellState = {
  view: { kind: 'all' },
  sort: 'manual',
  grouping: 'list',
  query: '',
  includeCompleted: false,
  selected: null,
};

function reduce(state: ShellState, action: ShellAction): ShellState {
  switch (action.type) {
    case 'view':
      return { ...state, view: action.view, selected: null };
    case 'pane':
      return { ...state, ...action.patch };
    case 'select':
      return { ...state, selected: action.selected };
  }
}

const useStyles = makeStyles({
  root: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 },
  banners: { display: 'grid', gap: tokens.spacingVerticalXS },
  demo: { padding: tokens.spacingHorizontalS },
  body: { display: 'grid', flexGrow: 1, minHeight: 0, gridTemplateColumns: 'minmax(0, 1fr)' },
  wide: { gridTemplateColumns: '260px minmax(0, 1fr)' },
  wideDetails: { gridTemplateColumns: '260px minmax(0, 1fr) minmax(320px, 380px)' },
  navColumn: {
    borderRight: `1px solid ${tokens.colorNeutralStroke2}`,
    minHeight: 0,
    overflowY: 'auto',
  },
  paneColumn: { minHeight: 0, overflowY: 'auto' },
  detailsColumn: {
    borderLeft: `1px solid ${tokens.colorNeutralStroke2}`,
    minHeight: 0,
    overflowY: 'auto',
  },
});

export function Shell({ services, authState }: { services: Services; authState: AuthState }) {
  const { t } = useI18n();
  const styles = useStyles();
  const { repo, auth, config } = services;
  const snapshot = useRepoSnapshot(repo);
  const actions = useActions(repo);
  const narrow = useMediaQuery(NARROW_QUERY);
  const [state, dispatch] = useReducer(reduce, INITIAL);
  const [navOpen, setNavOpen] = useState(false);
  const [dialog, setDialog] = useState<ListDialog | null>(null);

  // A list that disappears (deleted elsewhere, or by this user) falls back to All.
  const view: View = useMemo(() => {
    if (state.view.kind !== 'list') return state.view;
    const { listId } = state.view;
    return !snapshot.loaded || snapshot.lists.some((list) => list.id === listId)
      ? state.view
      : { kind: 'all' };
  }, [state.view, snapshot.loaded, snapshot.lists]);

  const selectedTask: TaskRecord | undefined = useMemo(
    () =>
      state.selected
        ? snapshot.tasks.find(
            (task) => task.listId === state.selected?.listId && task.id === state.selected.taskId,
          )
        : undefined,
    [state.selected, snapshot.tasks],
  );

  const children = useMemo(
    () =>
      selectedTask
        ? snapshot.tasks
            .filter(
              (task) => task.listId === selectedTask.listId && task.parent === selectedTask.id,
            )
            .sort((a, b) => (a.position < b.position ? -1 : a.position > b.position ? 1 : 0))
        : [],
    [selectedTask, snapshot.tasks],
  );

  const openTask = useCallback(
    (task: TaskRecord) =>
      dispatch({ type: 'select', selected: { listId: task.listId, taskId: task.id } }),
    [],
  );
  const closeDetails = useCallback(() => dispatch({ type: 'select', selected: null }), []);
  const onChange = useCallback(
    (patch: Partial<PaneState>) => dispatch({ type: 'pane', patch }),
    [],
  );
  const selectView = useCallback((next: View) => {
    dispatch({ type: 'view', view: next });
    setNavOpen(false);
  }, []);

  const expired = authState.status === 'expired';
  const reconnecting = authState.status === 'expired' && authState.reconnecting === true;
  const anyFailed = Object.values(snapshot.listStatus).includes('failed');
  const closeDialog = () => setDialog(null);

  const sidebar = (
    <Sidebar
      snapshot={snapshot}
      view={view}
      authState={authState}
      auth={auth}
      actions={actions}
      onSelect={selectView}
      onDialog={(next) => {
        setNavOpen(false);
        setDialog(next);
      }}
    />
  );

  const details = selectedTask ? (
    <DetailsPanel
      key={`${selectedTask.listId}/${selectedTask.id}`}
      task={selectedTask}
      subtasks={children}
      lists={snapshot.lists}
      actions={actions}
      onClose={closeDetails}
      onSelectSubtask={openTask}
    />
  ) : null;

  return (
    <div className={styles.root}>
      <div className={styles.banners}>
        {config.fake ? (
          <div className={styles.demo}>
            <DemoBadge />
          </div>
        ) : null}
        {expired && !reconnecting ? (
          <MessageBar intent="warning" politeness="assertive">
            <MessageBarBody>
              {t('banner.expired')} {t('banner.expired.keep')}
              {authState.error ? ` ${t('banner.reconnectError')}.` : ''}
            </MessageBarBody>
            <MessageBarActions>
              <Button appearance="primary" onClick={() => void auth.signIn()}>
                {t('account.reconnect')}
              </Button>
            </MessageBarActions>
          </MessageBar>
        ) : null}
        {snapshot.sync === 'error' && snapshot.error !== null && !expired ? (
          <MessageBar intent="warning">
            <MessageBarBody>{t('banner.refreshFailed')}</MessageBarBody>
            <MessageBarActions>
              <Button onClick={() => void actions.refresh()}>{t('common.retry')}</Button>
            </MessageBarActions>
          </MessageBar>
        ) : null}
        {anyFailed ? (
          <MessageBar intent="warning">
            <MessageBarBody>{t('banner.partial')}</MessageBarBody>
          </MessageBar>
        ) : null}
        <ErrorBanner />
      </div>

      <div
        className={mergeClasses(
          styles.body,
          !narrow && (details ? styles.wideDetails : styles.wide),
        )}
      >
        {narrow ? null : <div className={styles.navColumn}>{sidebar}</div>}
        <div className={styles.paneColumn}>
          <TaskPane
            snapshot={snapshot}
            state={{ ...state, view }}
            selected={state.selected}
            actions={actions}
            narrow={narrow}
            onOpenNav={() => setNavOpen(true)}
            onOpen={openTask}
            onChange={onChange}
            onRetryList={(listId) => void repo.refreshList(listId)}
          />
        </div>
        {!narrow && details ? <div className={styles.detailsColumn}>{details}</div> : null}
      </div>

      {narrow ? (
        <>
          <OverlayDrawer
            open={navOpen}
            position="start"
            aria-label={t('nav.main')}
            onOpenChange={(_, data) => setNavOpen(data.open)}
          >
            <DrawerBody>{sidebar}</DrawerBody>
          </OverlayDrawer>
          <OverlayDrawer
            open={details !== null}
            position="end"
            size="medium"
            aria-label={t('details.label')}
            onOpenChange={(_, data) => {
              if (!data.open) closeDetails();
            }}
          >
            <DrawerBody>{details}</DrawerBody>
          </OverlayDrawer>
        </>
      ) : null}

      <TextPromptDialog
        open={dialog?.kind === 'new'}
        title={t('list.new.title')}
        label={t('list.name')}
        initial=""
        submitLabel={t('common.create')}
        onCancel={closeDialog}
        onSubmit={(name) => {
          closeDialog();
          void actions.createList(name);
        }}
      />
      <TextPromptDialog
        open={dialog?.kind === 'rename'}
        title={t('list.rename.title')}
        label={t('list.name')}
        initial={dialog?.kind === 'rename' ? dialog.list.title : ''}
        submitLabel={t('common.rename')}
        onCancel={closeDialog}
        onSubmit={(name) => {
          if (dialog?.kind === 'rename') void actions.renameList(dialog.list.id, name);
          closeDialog();
        }}
      />
      <ConfirmDialog
        open={dialog?.kind === 'delete'}
        title={t('list.delete.title', { name: dialog?.kind === 'delete' ? dialog.list.title : '' })}
        confirmLabel={t('common.delete')}
        onCancel={closeDialog}
        onConfirm={() => {
          if (dialog?.kind === 'delete') void actions.deleteList(dialog.list.id, dialog.list.title);
          closeDialog();
        }}
      >
        <p>{t('list.delete.body')}</p>
      </ConfirmDialog>
      <ConfirmDialog
        open={dialog?.kind === 'clear'}
        title={t('list.clearCompleted.title')}
        confirmLabel={t('list.clearCompleted')}
        onCancel={closeDialog}
        onConfirm={() => {
          if (dialog?.kind === 'clear') void actions.clearCompleted(dialog.list.id);
          closeDialog();
        }}
      >
        <p>
          {t('list.clearCompleted.body', {
            name: dialog?.kind === 'clear' ? dialog.list.title : '',
          })}
        </p>
      </ConfirmDialog>
      <AboutDialog open={dialog?.kind === 'about'} onClose={closeDialog} />
      <ExportDialog open={dialog?.kind === 'export'} snapshot={snapshot} onClose={closeDialog} />
      {dialog?.kind === 'import' ? (
        <ImportWizard services={services} onClose={closeDialog} />
      ) : null}
    </div>
  );
}
