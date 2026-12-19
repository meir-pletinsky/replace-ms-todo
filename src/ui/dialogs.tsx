import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Field,
  Input,
  Link,
  makeStyles,
  tokens,
} from '@fluentui/react-components';
import { useState, type ReactNode } from 'react';
import { useI18n, type MessageKey } from '../i18n';

const useStyles = makeStyles({
  list: { margin: 0, paddingInlineStart: '20px', display: 'grid', gap: '4px' },
  // max-content rows: a scroll container (such as a Fluent Link) has a minimum size of 0 and would
  // otherwise collapse to no height when the dialog is shorter than its content.
  stack: { display: 'grid', gridAutoRows: 'max-content', gap: tokens.spacingVerticalM },
});

export function ConfirmDialog({
  open,
  title,
  children,
  confirmLabel,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  children: ReactNode;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  return (
    <Dialog
      open={open}
      modalType="alert"
      onOpenChange={(_, data) => {
        if (!data.open) onCancel();
      }}
    >
      <DialogSurface>
        <DialogBody>
          <DialogTitle>{title}</DialogTitle>
          <DialogContent>{children}</DialogContent>
          <DialogActions>
            <Button appearance="secondary" onClick={onCancel}>
              {t('common.cancel')}
            </Button>
            <Button appearance="primary" onClick={onConfirm}>
              {confirmLabel}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

function PromptBody({
  title,
  label,
  initial,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  title: string;
  label: string;
  initial: string;
  submitLabel: string;
  onSubmit: (value: string) => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const [value, setValue] = useState(initial);
  const submit = () => {
    if (value.trim()) onSubmit(value);
  };
  return (
    <DialogBody>
      <DialogTitle>{title}</DialogTitle>
      <DialogContent>
        <Field label={label}>
          <Input
            value={value}
            dir="auto"
            autoFocus
            onChange={(_, data) => setValue(data.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                submit();
              }
            }}
          />
        </Field>
      </DialogContent>
      <DialogActions>
        <Button appearance="secondary" onClick={onCancel}>
          {t('common.cancel')}
        </Button>
        <Button appearance="primary" disabled={!value.trim()} onClick={submit}>
          {submitLabel}
        </Button>
      </DialogActions>
    </DialogBody>
  );
}

/** A single-text-field dialog (create or rename a list). Its state resets every time it opens. */
export function TextPromptDialog({
  open,
  ...rest
}: {
  open: boolean;
  title: string;
  label: string;
  initial: string;
  submitLabel: string;
  onSubmit: (value: string) => void;
  onCancel: () => void;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(_, data) => {
        if (!data.open) rest.onCancel();
      }}
    >
      <DialogSurface>{open ? <PromptBody {...rest} /> : null}</DialogSurface>
    </Dialog>
  );
}

const UNSUPPORTED: readonly MessageKey[] = [
  'about.unsupported.myDay',
  'about.unsupported.groups',
  'about.unsupported.tags',
  'about.unsupported.reminders',
  'about.unsupported.recurrence',
  'about.unsupported.notifications',
  'about.unsupported.saved',
  'about.unsupported.rich',
  'about.unsupported.sharing',
  'about.unsupported.assigned',
  'about.unsupported.offline',
];

export function privacyUrl(): string {
  return new URL(`${import.meta.env.BASE_URL}privacy.html`, window.location.origin).href;
}

export function AboutDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useI18n();
  const styles = useStyles();
  return (
    <Dialog
      open={open}
      onOpenChange={(_, data) => {
        if (!data.open) onClose();
      }}
    >
      <DialogSurface>
        <DialogBody>
          <DialogTitle>{t('about.title')}</DialogTitle>
          <DialogContent className={styles.stack}>
            <p>{t('about.intro')}</p>
            <p>{t('about.star')}</p>
            <p>{t('about.listMarker')}</p>
            <p>{t('about.memory')}</p>
            <p>{t('about.signinCache')}</p>
            <div>
              <strong>{t('about.unsupported.title')}</strong>
              <ul className={styles.list}>
                {UNSUPPORTED.map((key) => (
                  <li key={key}>{t(key)}</li>
                ))}
              </ul>
            </div>
            <Link href={privacyUrl()} target="_blank" rel="noopener noreferrer">
              {t('about.privacy')}
            </Link>
          </DialogContent>
          <DialogActions>
            <Button appearance="primary" onClick={onClose}>
              {t('common.close')}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
