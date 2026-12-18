/** Lets spreadsheet programs detect UTF-8 (Hebrew and Cyrillic text) in CSV downloads. */
export const UTF8_BOM = '\uFEFF';

const REVOKE_AFTER_MS = 10_000;

/** Saves text as a file entirely in the browser; nothing is uploaded anywhere. */
export function downloadText(filename: string, mime: string, content: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: `${mime};charset=utf-8` }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), REVOKE_AFTER_MS);
}

export function datedFilename(prefix: string, extension: string, now: Date = new Date()): string {
  return `${prefix}-${now.toISOString().slice(0, 10)}.${extension}`;
}
