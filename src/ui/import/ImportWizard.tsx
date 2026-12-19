import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Field,
  MessageBar,
  MessageBarBody,
  ProgressBar,
  Radio,
  RadioGroup,
  Spinner,
  makeStyles,
  tokens,
} from '@fluentui/react-components';
import { useEffect, useRef, useState } from 'react';
import { MAX_IMPORT_FILE_CHARS, ImportFileError, parseExportFile } from '../../import/exportFile';
import { GraphClient } from '../../import/graphClient';
import { readMicrosoftLists } from '../../import/graphReader';
import { mapGraphToPlan } from '../../import/graphMapper';
import { MicrosoftAuthError, type MicrosoftAuthSession } from '../../import/microsoftAuth';
import type { ImportPlan } from '../../import/plan';
import {
  buildImportReport,
  isFailure,
  reportToCsv,
  reportToJson,
  type ImportReport,
  type ReportKind,
} from '../../import/report';
import { runImport, type ImportOutcome, type ImportProgress } from '../../import/runner';
import { useI18n, type MessageKey } from '../../i18n';
import type { Services } from '../../services';
import { useAnnouncer } from '../announcer';
import { AppIcon } from '../icons';
import { useRepoSnapshot } from '../hooks';
import { UTF8_BOM, datedFilename, downloadText } from './download';
import { describeFileError, describeGraphError, describeMicrosoftError } from './errors';
import { PreviewStep, canStart, initialRows, toChoices, type Rows } from './PreviewStep';

type Source = 'microsoft' | 'file';

type Phase =
  | { name: 'source' }
  | { name: 'signing' }
  | { name: 'reading'; done: number; total: number }
  | { name: 'preview'; plan: ImportPlan; rows: Rows; skipDuplicates: boolean }
  | { name: 'running'; progress: ImportProgress; stopping: boolean }
  | { name: 'done'; outcome: ImportOutcome; report: ImportReport };

const useStyles = makeStyles({
  stack: { display: 'grid', gridAutoRows: 'max-content', gap: tokens.spacingVerticalM },
  muted: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200 },
  buttons: { display: 'flex', flexWrap: 'wrap', gap: tokens.spacingHorizontalS },
  heading: { margin: 0, fontSize: tokens.fontSizeBase300, fontWeight: tokens.fontWeightSemibold },
  attention: { margin: 0, paddingInlineStart: '20px', display: 'grid', gap: '2px' },
});

/** What the user most needs to see by name once the import has ended, most serious first. */
const ATTENTION_KINDS: readonly ReportKind[] = [
  'list_unreadable',
  'list_failed',
  'task_failed',
  'task_unconfirmed',
  'list_skipped',
];
const MAX_ATTENTION = 10;

const TITLE: Record<Phase['name'], MessageKey> = {
  source: 'import.title',
  signing: 'import.title',
  reading: 'import.title',
  preview: 'import.preview.title',
  running: 'import.running.title',
  done: 'import.done.completed',
};

/**
 * Import from Microsoft To Do (read-only, session-only token) or from an AltToDo export file.
 * Mount it only while it is open: all state, including the Microsoft token, is dropped on unmount.
 */
export function ImportWizard({ services, onClose }: { services: Services; onClose: () => void }) {
  const { t } = useI18n();
  const styles = useStyles();
  const { announce } = useAnnouncer();
  const snapshot = useRepoSnapshot(services.repo);
  const [source, setSource] = useState<Source>('microsoft');
  const [phase, setPhase] = useState<Phase>({ name: 'source' });
  const [error, setError] = useState<string | null>(null);
  const session = useRef<MicrosoftAuthSession | null>(null);
  const controller = useRef<AbortController | null>(null);

  const microsoftActive =
    source === 'microsoft' &&
    (phase.name === 'source' || phase.name === 'signing' || phase.name === 'reading');

  // The sign-in session lives only while the user can still need it; leaving it disposes the token.
  useEffect(() => {
    if (!microsoftActive || !services.microsoft.configured) return;
    const created = services.microsoft.createSession();
    session.current = created;
    created.prepare();
    return () => {
      created.dispose();
      if (session.current === created) session.current = null;
    };
  }, [microsoftActive, services.microsoft]);

  useEffect(
    () => () => {
      controller.current?.abort();
    },
    [],
  );

  const startController = () => {
    controller.current?.abort();
    const next = new AbortController();
    controller.current = next;
    return next;
  };

  const readMicrosoft = async () => {
    const current = session.current;
    if (!current) return;
    const abort = startController();
    setError(null);
    setPhase({ name: 'signing' });
    try {
      await current.signIn();
    } catch (failure) {
      if (abort.signal.aborted) return;
      setError(describeMicrosoftError(failure, t));
      setPhase({ name: 'source' });
      return;
    }
    if (abort.signal.aborted) return;
    try {
      const client = new GraphClient({
        getToken: () => {
          const token = current.getAccessToken();
          if (token === undefined) throw new MicrosoftAuthError('unknown', 'no token');
          return token;
        },
        fetchImpl: services.graphFetch,
      });
      setPhase({ name: 'reading', done: 0, total: 0 });
      const { data, unreadable } = await readMicrosoftLists(client, abort.signal, (done, total) =>
        setPhase({ name: 'reading', done, total }),
      );
      if (abort.signal.aborted) return;
      const plan = mapGraphToPlan(data, unreadable);
      current.dispose();
      setPhase({
        name: 'preview',
        plan,
        rows: initialRows(plan, snapshot),
        skipDuplicates: false,
      });
    } catch (failure) {
      if (abort.signal.aborted) return;
      setError(describeGraphError(failure, t));
      setPhase({ name: 'source' });
    }
  };

  const readFile = async (file: File) => {
    setError(null);
    setPhase({ name: 'reading', done: 0, total: 0 });
    try {
      if (file.size > MAX_IMPORT_FILE_CHARS * 4) throw new ImportFileError('too_large');
      const plan = parseExportFile(await file.text());
      setPhase({
        name: 'preview',
        plan,
        rows: initialRows(plan, snapshot),
        skipDuplicates: false,
      });
    } catch (failure) {
      setError(describeFileError(failure, t));
      setPhase({ name: 'source' });
    }
  };

  const start = async (current: Extract<Phase, { name: 'preview' }>) => {
    const abort = startController();
    const choices = toChoices(current.plan, current.rows);
    setPhase({ name: 'running', progress: { done: 0, total: 0 }, stopping: false });
    let outcome: ImportOutcome;
    try {
      outcome = await runImport(services.repo, current.plan, choices, {
        signal: abort.signal,
        skipDuplicates: current.skipDuplicates,
        onProgress: (progress) =>
          setPhase((now) => (now.name === 'running' ? { ...now, progress } : now)),
      });
    } catch {
      outcome = { status: 'stopped', createdLists: 0, createdTasks: 0, entries: [] };
    }
    const imported = new Set(
      current.plan.lists
        .filter((list) => choices[list.sourceId]?.mode !== 'skip')
        .map((list) => list.sourceId),
    );
    setPhase({
      name: 'done',
      outcome,
      report: buildImportReport(current.plan, imported, outcome),
    });
    announce(t('import.done.announce'));
  };

  const stop = () => {
    controller.current?.abort();
    setPhase((now) => (now.name === 'running' ? { ...now, stopping: true } : now));
  };

  const locked = phase.name === 'running';
  const title =
    phase.name === 'done'
      ? t(
          phase.outcome.status === 'completed'
            ? 'import.done.completed'
            : phase.outcome.status === 'cancelled'
              ? 'import.done.cancelled'
              : 'import.done.stopped',
        )
      : t(TITLE[phase.name]);

  const saveReport = (format: 'json' | 'csv', report: ImportReport) => {
    if (format === 'json') {
      downloadText(
        datedFilename('alttodo-import-report', 'json'),
        'application/json',
        reportToJson(report),
      );
    } else {
      downloadText(
        datedFilename('alttodo-import-report', 'csv'),
        'text/csv',
        UTF8_BOM + reportToCsv(report),
      );
    }
  };

  return (
    <Dialog
      open
      modalType="modal"
      onOpenChange={(_, data) => {
        if (!data.open && !locked) onClose();
      }}
    >
      <DialogSurface>
        <DialogBody>
          <DialogTitle>{title}</DialogTitle>
          <DialogContent className={styles.stack}>
            {error ? (
              <MessageBar intent="error">
                <MessageBarBody>{error}</MessageBarBody>
              </MessageBar>
            ) : null}

            {phase.name === 'source' ? (
              <>
                <Field label={t('import.source.legend')}>
                  <RadioGroup
                    value={source}
                    onChange={(_, data) => {
                      setSource(data.value as Source);
                      setError(null);
                    }}
                  >
                    <Radio value="microsoft" label={t('import.source.microsoft')} />
                    <Radio value="file" label={t('import.source.file')} />
                  </RadioGroup>
                </Field>
                {source === 'microsoft' ? (
                  <>
                    <p>{t('import.ms.intro')}</p>
                    {services.microsoft.configured ? null : (
                      <MessageBar intent="warning">
                        <MessageBarBody>{t('import.ms.notConfigured')}</MessageBarBody>
                      </MessageBar>
                    )}
                  </>
                ) : (
                  <>
                    <p>{t('import.file.intro')}</p>
                    <Field label={t('import.file.label')}>
                      {(fieldProps) => (
                        <input
                          {...fieldProps}
                          type="file"
                          accept=".json,application/json"
                          onChange={(event) => {
                            const file = event.target.files?.[0];
                            event.target.value = '';
                            if (file) void readFile(file);
                          }}
                        />
                      )}
                    </Field>
                  </>
                )}
              </>
            ) : null}

            {phase.name === 'signing' ? <Spinner label={t('import.ms.signingIn')} /> : null}

            {phase.name === 'reading' ? (
              <Spinner
                label={
                  source === 'file'
                    ? t('import.file.reading')
                    : phase.total > 0
                      ? t('import.ms.readingProgress', {
                          done: Math.min(phase.done + 1, phase.total),
                          total: phase.total,
                        })
                      : t('import.ms.reading')
                }
              />
            ) : null}

            {phase.name === 'preview' ? (
              <PreviewStep
                plan={phase.plan}
                snapshot={snapshot}
                rows={phase.rows}
                skipDuplicates={phase.skipDuplicates}
                onRowsChange={(rows) => setPhase({ ...phase, rows })}
                onSkipDuplicatesChange={(skipDuplicates) => setPhase({ ...phase, skipDuplicates })}
              />
            ) : null}

            {phase.name === 'running' ? (
              <>
                <ProgressBar
                  aria-label={t('import.running.title')}
                  value={phase.progress.done}
                  max={Math.max(phase.progress.total, 1)}
                />
                <p role="status">
                  {t('import.running.progress', {
                    done: phase.progress.done,
                    total: phase.progress.total,
                  })}
                </p>
                {phase.progress.list ? (
                  <p dir="auto">{t('import.running.list', { name: phase.progress.list })}</p>
                ) : null}
                <p className={styles.muted}>{t('import.running.hint')}</p>
              </>
            ) : null}

            {phase.name === 'done' ? (
              <DoneStep
                outcome={phase.outcome}
                report={phase.report}
                onSave={(format) => saveReport(format, phase.report)}
              />
            ) : null}
          </DialogContent>

          <DialogActions>
            {phase.name === 'source' ? (
              <>
                <Button appearance="secondary" onClick={onClose}>
                  {t('common.close')}
                </Button>
                {source === 'microsoft' ? (
                  <Button
                    appearance="primary"
                    disabled={!services.microsoft.configured}
                    onClick={() => void readMicrosoft()}
                  >
                    {t('import.ms.signIn')}
                  </Button>
                ) : null}
              </>
            ) : null}

            {phase.name === 'signing' || phase.name === 'reading' ? (
              <Button appearance="secondary" onClick={onClose}>
                {t('common.cancel')}
              </Button>
            ) : null}

            {phase.name === 'preview' ? (
              <>
                <Button appearance="secondary" onClick={onClose}>
                  {t('common.cancel')}
                </Button>
                <Button appearance="secondary" onClick={() => setPhase({ name: 'source' })}>
                  {t('import.back')}
                </Button>
                <Button
                  appearance="primary"
                  disabled={!canStart(phase.plan, phase.rows)}
                  onClick={() => void start(phase)}
                >
                  {t('import.start')}
                </Button>
              </>
            ) : null}

            {phase.name === 'running' ? (
              <Button appearance="secondary" disabled={phase.stopping} onClick={stop}>
                {t('import.running.stop')}
              </Button>
            ) : null}

            {phase.name === 'done' ? (
              <Button appearance="primary" onClick={onClose}>
                {t('common.close')}
              </Button>
            ) : null}
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

function DoneStep({
  outcome,
  report,
  onSave,
}: {
  outcome: ImportOutcome;
  report: ImportReport;
  onSave: (format: 'json' | 'csv') => void;
}) {
  const { t } = useI18n();
  const styles = useStyles();
  const failures = report.entries.filter(isFailure).length;
  const attention = ATTENTION_KINDS.flatMap((kind) =>
    report.entries.filter((entry) => entry.kind === kind),
  );
  return (
    <>
      <p>
        {t('import.done.summary', { lists: outcome.createdLists, tasks: outcome.createdTasks })}
      </p>
      {outcome.status === 'stopped' ? (
        <MessageBar intent="warning">
          <MessageBarBody>{t('import.done.interrupted')}</MessageBarBody>
        </MessageBar>
      ) : null}
      {failures > 0 ? <p>{t('import.done.failures', { count: failures })}</p> : null}
      {attention.length > 0 ? (
        <section aria-labelledby="import-done-attention" className={styles.stack}>
          <h3 id="import-done-attention" className={styles.heading}>
            {t('import.done.attention.title')}
          </h3>
          <ul className={styles.attention}>
            {attention.slice(0, MAX_ATTENTION).map((entry, index) => (
              <li key={`${entry.kind}:${index}`}>
                {t(`import.kind.${entry.kind}` satisfies MessageKey)}:{' '}
                <bdi dir="auto">{[entry.list, entry.task].filter(Boolean).join(' › ')}</bdi>
                {entry.detail ? ` (${entry.detail})` : ''}
              </li>
            ))}
          </ul>
          {attention.length > MAX_ATTENTION ? (
            <span className={styles.muted}>
              {t('import.done.attention.more', { count: attention.length - MAX_ATTENTION })}
            </span>
          ) : null}
        </section>
      ) : null}
      <p className={styles.muted}>{t('import.done.report')}</p>
      <div className={styles.buttons}>
        <Button icon={<AppIcon name="download" />} onClick={() => onSave('json')}>
          {t('import.done.reportJson')}
        </Button>
        <Button icon={<AppIcon name="download" />} onClick={() => onSave('csv')}>
          {t('import.done.reportCsv')}
        </Button>
      </div>
    </>
  );
}
