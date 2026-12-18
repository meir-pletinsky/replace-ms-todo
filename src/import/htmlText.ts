const SKIPPED = new Set(['script', 'style', 'head', 'title', 'template', 'noscript']);

const BLOCK = new Set([
  'p',
  'div',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'ul',
  'ol',
  'table',
  'tr',
  'blockquote',
  'pre',
  'section',
  'article',
  'header',
  'footer',
  'hr',
]);

/** Elements whose meaning survives in plain text; any other tag counts as lost formatting. */
const PLAIN_SAFE = new Set([
  'html',
  'head',
  'body',
  'meta',
  'title',
  'p',
  'div',
  'span',
  'br',
  'a',
]);

const SAFE_LINK = /^(https?:|mailto:)/i;

export interface HtmlConversion {
  text: string;
  formattingLost: boolean;
}

/**
 * Converts task-body HTML to plain text. The markup is parsed by `DOMParser`, which builds an inert
 * document: scripts never run and nothing is fetched.
 */
export function htmlToText(html: string): HtmlConversion {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  let out = '';
  let formattingLost = false;

  const lineBreak = (): void => {
    if (out !== '' && !out.endsWith('\n')) out += '\n';
  };
  const walk = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      out += (node.nodeValue ?? '').replace(/\s+/g, ' ');
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const element = node as Element;
    const tag = element.tagName.toLowerCase();
    if (SKIPPED.has(tag)) return;
    if (!PLAIN_SAFE.has(tag) && tag !== 'li') formattingLost = true;
    if (tag === 'br') {
      out += '\n';
      return;
    }
    const block = BLOCK.has(tag) || tag === 'li';
    if (block) lineBreak();
    if (tag === 'li') out += '- ';
    const start = out.length;
    node.childNodes.forEach(walk);
    if (tag === 'a') {
      const href = element.getAttribute('href')?.trim() ?? '';
      if (SAFE_LINK.test(href) && out.slice(start).trim() !== href) out += ` (${href})`;
    }
    if (block) lineBreak();
  };
  walk(doc.documentElement);

  const text = out
    .replace(/[ \t]*\n[ \t]*/g, '\n')
    .replace(/ {2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { text, formattingLost };
}
