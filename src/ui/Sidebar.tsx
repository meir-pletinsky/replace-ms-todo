import {
  Button,
  Menu,
  MenuItem,
  MenuList,
  MenuPopover,
  MenuTrigger,
  Spinner,
  makeStyles,
  mergeClasses,
  tokens,
} from '@fluentui/react-components';
import type { AuthController, AuthState } from '../auth/types';
import type { RepoSnapshot } from '../data/repository';
import { listCounts } from '../domain/selectors';
import type { ListView } from '../domain/types';
import { useI18n } from '../i18n';
import type { Actions } from './actions';
import { LanguageSelect } from './controls';
import { AppIcon, type IconName } from './icons';
import { IMPORTED_ICON_COLOR } from './importedColor';
import { LogoMark } from './LogoMark';
import { VisuallyHidden } from './announcer';
import { VersionLine } from './VersionLine';
import type { View } from './viewModel';

export type ListDialog =
  | { kind: 'new' }
  | { kind: 'rename'; list: ListView }
  | { kind: 'delete'; list: ListView }
  | { kind: 'clear'; list: ListView }
  | { kind: 'import' }
  | { kind: 'export' }
  | { kind: 'about' };

export interface SidebarProps {
  snapshot: RepoSnapshot;
  view: View;
  authState: AuthState;
  auth: AuthController;
  actions: Actions;
  onSelect: (view: View) => void;
  onDialog: (dialog: ListDialog) => void;
}

const useStyles = makeStyles({
  nav: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spacingVerticalM,
    padding: tokens.spacingHorizontalM,
    boxSizing: 'border-box',
    height: '100%',
    overflowX: 'hidden',
    overflowY: 'auto',
  },
  brand: {
    margin: 0,
    display: 'flex',
    alignItems: 'center',
    gap: tokens.spacingHorizontalS,
    fontSize: tokens.fontSizeBase500,
    fontWeight: tokens.fontWeightSemibold,
  },
  // A single column that may shrink below the width of a long list name.
  list: {
    margin: 0,
    padding: 0,
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr)',
    gap: tokens.spacingVerticalXXS,
  },
  item: { listStyle: 'none', display: 'flex', alignItems: 'center', minWidth: 0 },
  entry: {
    flexGrow: 1,
    justifyContent: 'flex-start',
    minWidth: 0,
    maxWidth: 'none',
    textAlign: 'start',
  },
  more: { flexShrink: 0 },
  importedIcon: {
    display: 'inline-flex',
    color: IMPORTED_ICON_COLOR.light,
    '@media (prefers-color-scheme: dark)': { color: IMPORTED_ICON_COLOR.dark },
  },
  current: { backgroundColor: tokens.colorNeutralBackground1Selected },
  label: {
    flexGrow: 1,
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  count: {
    flexShrink: 0,
    marginInlineStart: tokens.spacingHorizontalS,
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase200,
  },
  failed: {
    flexShrink: 0,
    marginInlineStart: tokens.spacingHorizontalS,
    color: tokens.colorPaletteRedForeground1,
    fontSize: tokens.fontSizeBase200,
  },
  heading: {
    margin: 0,
    fontSize: tokens.fontSizeBase200,
    fontWeight: tokens.fontWeightSemibold,
    color: tokens.colorNeutralForeground3,
    textTransform: 'uppercase',
  },
  spacer: { flexGrow: 1 },
  actions: { display: 'grid', gap: tokens.spacingVerticalXXS },
  action: { justifyContent: 'flex-start' },
  footer: { display: 'grid', gap: tokens.spacingVerticalXS },
  status: {
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: tokens.spacingHorizontalS,
    fontSize: tokens.fontSizeBase200,
    color: tokens.colorNeutralForeground3,
  },
  account: { overflowWrap: 'anywhere', fontSize: tokens.fontSizeBase200 },
});

function sameView(a: View, b: View): boolean {
  return a.kind === b.kind && (a.kind !== 'list' || (b.kind === 'list' && a.listId === b.listId));
}

export function Sidebar({
  snapshot,
  view,
  authState,
  auth,
  actions,
  onSelect,
  onDialog,
}: SidebarProps) {
  const { t, formatTime } = useI18n();
  const styles = useStyles();

  const entry = (target: View, icon: IconName, label: string, extra?: string) => {
    const current = sameView(view, target);
    return (
      <li className={styles.item} key={target.kind === 'list' ? target.listId : target.kind}>
        <Button
          appearance="subtle"
          className={mergeClasses(styles.entry, current && styles.current)}
          icon={<AppIcon name={icon} />}
          aria-current={current ? 'page' : undefined}
          onClick={() => onSelect(target)}
        >
          <span className={styles.label}>
            <bdi dir="auto">{label}</bdi>
          </span>
          {extra ? <span className={styles.count}>{extra}</span> : null}
        </Button>
      </li>
    );
  };

  const user = authState.status === 'signed-out' ? undefined : authState.user;
  const expired = authState.status === 'expired';
  const accountName = user?.name ?? user?.email ?? '';
  const syncLabel =
    snapshot.sync === 'updating'
      ? t('sync.updating')
      : snapshot.sync === 'error'
        ? t('sync.error')
        : t('sync.idle');

  return (
    <nav className={styles.nav} aria-label={t('nav.main')}>
      <h2 className={styles.brand}>
        <LogoMark size={24} />
        {t('app.name')}
      </h2>

      <ul className={styles.list}>
        {entry({ kind: 'all' }, 'list', t('nav.all'))}
        {entry({ kind: 'important' }, 'star', t('nav.important'))}
        {entry({ kind: 'planned' }, 'calendar', t('nav.planned'))}
        {entry({ kind: 'completed' }, 'checkCircle', t('nav.completed'))}
      </ul>

      <h3 className={styles.heading}>{t('nav.lists')}</h3>
      <ul className={styles.list}>
        {snapshot.lists.map((list) => {
          const counts = listCounts(snapshot.tasks, list.id);
          const failed = snapshot.listStatus[list.id] === 'failed';
          const target: View = { kind: 'list', listId: list.id };
          const current = sameView(view, target);
          return (
            <li className={styles.item} key={list.id}>
              <Button
                appearance="subtle"
                className={mergeClasses(styles.entry, current && styles.current)}
                icon={
                  list.imported ? (
                    <span
                      className={styles.importedIcon}
                      title={t('list.importedLabel')}
                      data-imported="true"
                    >
                      <AppIcon name="list" />
                    </span>
                  ) : (
                    <AppIcon name="list" />
                  )
                }
                aria-current={current ? 'page' : undefined}
                onClick={() => onSelect(target)}
              >
                <span className={styles.label} title={list.title}>
                  <bdi dir="auto">{list.title}</bdi>
                </span>
                {list.imported ? <VisuallyHidden>{t('list.importedLabel')}</VisuallyHidden> : null}
                {failed ? (
                  <span className={styles.failed}>{t('list.failedBadge')}</span>
                ) : (
                  <span
                    className={styles.count}
                    aria-label={t('list.counts', {
                      incomplete: counts.incomplete,
                      completed: counts.completed,
                    })}
                  >
                    {counts.incomplete}
                  </span>
                )}
              </Button>
              <Menu>
                <MenuTrigger disableButtonEnhancement>
                  <Button
                    appearance="subtle"
                    className={styles.more}
                    icon={<AppIcon name="more" />}
                    aria-label={t('list.actions', { name: list.title })}
                  />
                </MenuTrigger>
                <MenuPopover>
                  <MenuList>
                    <MenuItem onClick={() => onDialog({ kind: 'rename', list })}>
                      {t('list.rename')}
                    </MenuItem>
                    <MenuItem onClick={() => void actions.setListImported(list, !list.imported)}>
                      {t(list.imported ? 'list.unmarkImported' : 'list.markImported')}
                    </MenuItem>
                    <MenuItem onClick={() => onDialog({ kind: 'clear', list })}>
                      {t('list.clearCompleted')}
                    </MenuItem>
                    <MenuItem onClick={() => onDialog({ kind: 'delete', list })}>
                      {t('list.delete')}
                    </MenuItem>
                  </MenuList>
                </MenuPopover>
              </Menu>
            </li>
          );
        })}
      </ul>
      <div className={styles.actions}>
        <Button
          appearance="subtle"
          className={styles.action}
          icon={<AppIcon name="add" />}
          onClick={() => onDialog({ kind: 'new' })}
        >
          {t('nav.addList')}
        </Button>
        <Button
          appearance="subtle"
          className={styles.action}
          icon={<AppIcon name="upload" />}
          onClick={() => onDialog({ kind: 'import' })}
        >
          {t('nav.import')}
        </Button>
        <Button
          appearance="subtle"
          className={styles.action}
          icon={<AppIcon name="download" />}
          onClick={() => onDialog({ kind: 'export' })}
        >
          {t('nav.export')}
        </Button>
      </div>

      <div className={styles.spacer} />

      <div className={styles.footer}>
        <div className={styles.status} role="group" aria-label={t('sync.refresh')}>
          {snapshot.sync === 'updating' ? <Spinner size="extra-tiny" /> : null}
          <span>{syncLabel}</span>
          {snapshot.pending > 0 ? (
            <span>{t('sync.pending', { count: snapshot.pending })}</span>
          ) : null}
          {snapshot.lastRefreshed ? (
            <span>
              {t('sync.lastRefreshed', { time: formatTime(new Date(snapshot.lastRefreshed)) })}
            </span>
          ) : null}
          <Button
            size="small"
            appearance="subtle"
            icon={<AppIcon name="refresh" />}
            aria-label={t('sync.refresh')}
            disabled={snapshot.sync === 'updating' || expired}
            onClick={() => void actions.refresh()}
          />
        </div>

        {accountName ? (
          <div className={styles.account}>{t('account.signedInAs', { name: accountName })}</div>
        ) : null}
        {expired ? (
          <Button
            appearance="primary"
            disabled={authState.status === 'expired' && authState.reconnecting === true}
            onClick={() => void auth.signIn()}
          >
            {t('account.reconnect')}
          </Button>
        ) : null}
        <Button
          appearance="subtle"
          className={styles.action}
          icon={<AppIcon name="person" />}
          onClick={() => void auth.signIn({ selectAccount: true })}
        >
          {t('account.switch')}
        </Button>
        <Button
          appearance="subtle"
          className={styles.action}
          icon={<AppIcon name="signOut" />}
          onClick={() => void auth.signOut()}
        >
          {t('account.signOut')}
        </Button>
        <LanguageSelect />
        <Button
          appearance="subtle"
          className={styles.action}
          icon={<AppIcon name="info" />}
          onClick={() => onDialog({ kind: 'about' })}
        >
          {t('about.open')}
        </Button>
        <VersionLine />
      </div>
    </nav>
  );
}
