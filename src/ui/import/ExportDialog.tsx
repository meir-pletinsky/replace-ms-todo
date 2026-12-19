import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  MessageBar,
  MessageBarBody,
  makeStyles,
  tokens,
} from '@fluentui/react-components';
import type { RepoSnapshot } from '../../data/repository';
import { buildExport, exportToCsv, exportToJson } from '../../import/exportFile';
import { useI18n } from '../../i18n';
import { useAnnouncer } from '../announcer';
import { AppIcon } from '../icons';
import { UTF8_BOM, datedFilename, downloadText } from './download';

const useStyles = makeStyles({
  stack: { display: 'grid', gridAutoRows: 'max-content', gap: tokens.spacingVerticalM },
  option: { display: 'grid', gap: tokens.spacingVerticalXXS, justifyItems: 'start' },
  hint: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200 },
});

/** Downloads every list and task as JSON (re-importable) or CSV (for spreadsheets). */
export function ExportDialog({
  open,
  snapshot,
  onClose,
}: {
  open: boolean;
  snapshot: RepoSnapshot;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const styles = useStyles();
  const { announce } = useAnnouncer();
  const ready = snapshot.complete;

  const save = (format: 'json' | 'csv') => {
    const file = buildExport({ lists: snapshot.lists, tasks: snapshot.tasks });
    if (format === 'json') {
      downloadText(datedFilename('alttodo-export', 'json'), 'application/json', exportToJson(file));
    } else {
      downloadText(
        datedFilename('alttodo-export', 'csv'),
        'text/csv',
        UTF8_BOM + exportToCsv(file),
      );
    }
    announce(t('export.started'));
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(_, data) => {
        if (!data.open) onClose();
      }}
    >
      <DialogSurface>
        <DialogBody>
          <DialogTitle>{t('export.title')}</DialogTitle>
          <DialogContent className={styles.stack}>
            <p>{t('export.intro')}</p>
            {ready ? null : (
              <MessageBar intent="warning">
                <MessageBarBody>{t('export.incomplete')}</MessageBarBody>
              </MessageBar>
            )}
            <div className={styles.option}>
              <Button
                appearance="primary"
                icon={<AppIcon name="download" />}
                disabled={!ready}
                onClick={() => save('json')}
              >
                {t('export.json')}
              </Button>
              <span className={styles.hint}>{t('export.json.hint')}</span>
            </div>
            <div className={styles.option}>
              <Button
                icon={<AppIcon name="download" />}
                disabled={!ready}
                onClick={() => save('csv')}
              >
                {t('export.csv')}
              </Button>
              <span className={styles.hint}>{t('export.csv.hint')}</span>
            </div>
          </DialogContent>
          <DialogActions>
            <Button appearance="secondary" onClick={onClose}>
              {t('common.close')}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
