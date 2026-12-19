import {
  Button,
  Checkbox,
  Field,
  Input,
  Select,
  makeStyles,
  tokens,
} from '@fluentui/react-components';
import { useMemo } from 'react';
import type { RepoSnapshot } from '../../data/repository';
import {
  countPlan,
  countTasks,
  defaultChoices,
  findDuplicates,
  findExistingLists,
  findImportedMatch,
  uniqueListName,
  type ImportPlan,
  type ListChoice,
} from '../../import/plan';
import type { ListView } from '../../domain/types';
import { summarizeReport } from '../../import/report';
import { useI18n, type MessageKey } from '../../i18n';

const NEW_LIST = 'new';

export interface Row {
  include: boolean;
  /** `new`, or the id of an existing Google list. */
  target: string;
  /** Name used when the target is a new list. */
  name: string;
}

export type Rows = Readonly<Record<string, Row>>;

export function initialRows(plan: ImportPlan, snapshot: RepoSnapshot): Rows {
  const choices = defaultChoices(plan, snapshot.lists);
  const titles = snapshot.lists.map((list) => list.title);
  const rows: Record<string, Row> = {};
  for (const list of plan.lists) {
    const choice = choices[list.sourceId];
    rows[list.sourceId] = {
      include: choice?.mode !== 'skip',
      target: choice?.mode === 'existing' ? choice.listId : NEW_LIST,
      // Also the fallback name if the user switches a pre-selected list back to "A new list".
      name: choice?.mode === 'new' ? choice.name : uniqueListName(list.name, titles),
    };
  }
  return rows;
}

const includedLists = (plan: ImportPlan, rows: Rows) =>
  plan.lists.filter((list) => rows[list.sourceId]?.include);

/** At least one list is chosen and every chosen new list has a name. */
export function canStart(plan: ImportPlan, rows: Rows): boolean {
  const included = includedLists(plan, rows);
  return (
    included.length > 0 &&
    included.every((list) => {
      const row = rows[list.sourceId];
      return row !== undefined && (row.target !== NEW_LIST || row.name.trim() !== '');
    })
  );
}

export function toChoices(plan: ImportPlan, rows: Rows): Record<string, ListChoice> {
  const choices: Record<string, ListChoice> = {};
  for (const list of plan.lists) {
    const row = rows[list.sourceId];
    if (!row?.include) choices[list.sourceId] = { mode: 'skip' };
    else if (row.target === NEW_LIST)
      choices[list.sourceId] = { mode: 'new', name: row.name.trim() };
    else choices[list.sourceId] = { mode: 'existing', listId: row.target };
  }
  return choices;
}

const useStyles = makeStyles({
  stack: { display: 'grid', gap: tokens.spacingVerticalM },
  lists: { display: 'grid', gap: tokens.spacingVerticalS, margin: 0, padding: 0 },
  card: {
    listStyle: 'none',
    display: 'grid',
    gap: tokens.spacingVerticalS,
    padding: tokens.spacingHorizontalM,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusMedium,
  },
  muted: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200 },
  heading: { margin: 0, fontSize: tokens.fontSizeBase300, fontWeight: tokens.fontWeightSemibold },
  notes: { margin: 0, paddingInlineStart: '20px', display: 'grid', gap: '2px' },
  warning: { margin: 0, color: tokens.colorPaletteDarkOrangeForeground1 },
});

/** The mapping step: shows what was found, lets the user choose destinations, warns about losses. */
export function PreviewStep({
  plan,
  snapshot,
  rows,
  skipDuplicates,
  onRowsChange,
  onSkipDuplicatesChange,
}: {
  plan: ImportPlan;
  snapshot: RepoSnapshot;
  rows: Rows;
  skipDuplicates: boolean;
  onRowsChange: (rows: Rows) => void;
  onSkipDuplicatesChange: (skip: boolean) => void;
}) {
  const { t } = useI18n();
  const styles = useStyles();

  const update = (sourceId: string, patch: Partial<Row>) => {
    const current = rows[sourceId];
    if (current) onRowsChange({ ...rows, [sourceId]: { ...current, ...patch } });
  };

  const totals = countPlan(plan);

  const duplicateCount = useMemo(() => {
    let found = 0;
    for (const list of includedLists(plan, rows)) {
      const row = rows[list.sourceId];
      if (row && row.target !== NEW_LIST) {
        found += findDuplicates(list, snapshot.tasks, row.target).size;
      }
    }
    return found;
  }, [plan, rows, snapshot.tasks]);

  const includedIds = new Set(includedLists(plan, rows).map((list) => list.sourceId));

  // Lists that already exist in Google Tasks under this name (a marked list is preferred).
  const existingMatches = useMemo(() => {
    const matches = new Map<string, ListView>();
    for (const list of plan.lists) {
      const match =
        findImportedMatch(list.name, snapshot.lists) ??
        findExistingLists(list.name, snapshot.lists)[0];
      if (match) matches.set(list.sourceId, match);
    }
    return matches;
  }, [plan.lists, snapshot.lists]);
  const untickable = plan.lists.filter((list) => {
    const row = rows[list.sourceId];
    return row?.include === true && row.target === NEW_LIST && existingMatches.has(list.sourceId);
  });
  const untickExisting = () => {
    const next: Record<string, Row> = { ...rows };
    for (const list of untickable) {
      const row = next[list.sourceId];
      if (row) next[list.sourceId] = { ...row, include: false };
    }
    onRowsChange(next);
  };
  const unreadable = plan.report.filter((entry) => entry.kind === 'list_unreadable');
  const notes = summarizeReport(
    plan.report.filter(
      (entry) =>
        entry.kind !== 'list_unreadable' &&
        (entry.listId === undefined || includedIds.has(entry.listId)),
    ),
  );

  return (
    <div className={styles.stack}>
      <p>{t('import.preview.totals', { lists: totals.lists, tasks: totals.tasks })}</p>
      {unreadable.map((entry, index) => (
        <p key={`${entry.list}:${index}`} role="alert" dir="auto" className={styles.warning}>
          {t('import.preview.unreadable', { name: entry.list ?? '', detail: entry.detail ?? '' })}
        </p>
      ))}
      {plan.lists.length === 0 ? <p>{t('import.preview.empty')}</p> : null}

      {plan.lists.length > 0 ? (
        <section aria-labelledby="import-preview-lists" className={styles.stack}>
          <h3 id="import-preview-lists" className={styles.heading}>
            {t('import.preview.lists')}
          </h3>
          {existingMatches.size > 0 ? (
            <div>
              <Button disabled={untickable.length === 0} onClick={untickExisting}>
                {t('import.preview.untickExisting', { count: untickable.length })}
              </Button>
            </div>
          ) : null}
          <ul className={styles.lists}>
            {plan.lists.map((list) => {
              const row = rows[list.sourceId];
              if (!row) return null;
              const counts = countTasks(list);
              const match = existingMatches.get(list.sourceId);
              return (
                <li key={list.sourceId} className={styles.card}>
                  <Checkbox
                    checked={row.include}
                    label={<span dir="auto">{t('import.list.include', { name: list.name })}</span>}
                    onChange={(_, data) =>
                      update(list.sourceId, { include: data.checked === true })
                    }
                  />
                  <span className={styles.muted}>
                    {t('import.list.counts', { tasks: counts.tasks, subtasks: counts.subtasks })}
                    {list.skipByDefault ? ` · ${t('import.list.optIn')}` : ''}
                  </span>
                  {match ? (
                    <span dir="auto" className={styles.warning}>
                      {t(
                        match.imported && row.target === match.id
                          ? 'import.list.existsImported'
                          : 'import.list.exists',
                        { name: match.title },
                      )}
                    </span>
                  ) : null}
                  {row.include ? (
                    <>
                      <Field label={t('import.list.destination')}>
                        <Select
                          value={row.target}
                          onChange={(_, data) => update(list.sourceId, { target: data.value })}
                        >
                          <option value={NEW_LIST}>{t('import.list.destination.new')}</option>
                          {snapshot.lists.map((existing) => (
                            <option key={existing.id} value={existing.id}>
                              {t(
                                existing.imported
                                  ? 'import.list.destination.existingImported'
                                  : 'import.list.destination.existing',
                                { name: existing.title },
                              )}
                            </option>
                          ))}
                        </Select>
                      </Field>
                      {row.target === NEW_LIST ? (
                        <Field label={t('import.list.newName')}>
                          <Input
                            value={row.name}
                            dir="auto"
                            onChange={(_, data) => update(list.sourceId, { name: data.value })}
                          />
                        </Field>
                      ) : null}
                    </>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      {snapshot.complete ? null : (
        <p className={styles.warning}>{t('import.preview.incomplete')}</p>
      )}

      {duplicateCount > 0 ? (
        <div className={styles.stack}>
          <p className={styles.warning}>
            {t('import.preview.duplicates', { count: duplicateCount })}
          </p>
          <Checkbox
            checked={skipDuplicates}
            label={t('import.preview.skipDuplicates')}
            onChange={(_, data) => onSkipDuplicatesChange(data.checked === true)}
          />
        </div>
      ) : null}

      {notes.size > 0 ? (
        <section aria-labelledby="import-preview-notes" className={styles.stack}>
          <h3 id="import-preview-notes" className={styles.heading}>
            {t('import.preview.notes.title')}
          </h3>
          <ul className={styles.notes}>
            {[...notes].map(([kind, count]) => (
              <li key={kind}>
                {t('import.kindLine', {
                  label: t(`import.kind.${kind}` satisfies MessageKey),
                  count,
                })}
              </li>
            ))}
          </ul>
          <span className={styles.muted}>{t('import.preview.notes.hint')}</span>
        </section>
      ) : null}

      <p className={styles.muted}>{t('import.preview.twice')}</p>
    </div>
  );
}
