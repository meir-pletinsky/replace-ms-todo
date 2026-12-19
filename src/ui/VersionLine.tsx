import { Link, makeStyles, tokens } from '@fluentui/react-components';
import { useMemo } from 'react';
import { BUILD_INFO, type BuildInfo } from '../buildInfo';
import { useI18n } from '../i18n';
import { buildVersionLine } from './versionFormat';

const useStyles = makeStyles({
  line: {
    margin: 0,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground3,
    overflowWrap: 'anywhere',
  },
});

/** Muted "Version <hash> · built <time>" line; build metadata only, no network request. */
export function VersionLine({ info = BUILD_INFO }: { info?: BuildInfo }) {
  const { t, locale } = useI18n();
  const styles = useStyles();
  const line = useMemo(() => buildVersionLine(info, t, locale), [info, t, locale]);

  return (
    <p className={styles.line} title={line.title} data-testid="version-line">
      {line.segments.map((segment, index) => {
        if (segment.kind === 'text') return segment.text;
        // Isolated and left-to-right so the digits keep their order inside right-to-left text.
        const value = (
          <bdi dir="ltr" key={index}>
            {segment.text}
          </bdi>
        );
        return segment.kind === 'hash' && line.commitUrl ? (
          <Link
            key={index}
            href={line.commitUrl}
            target="_blank"
            rel="noopener noreferrer"
            appearance="subtle"
            inline
          >
            {value}
          </Link>
        ) : (
          value
        );
      })}
    </p>
  );
}
