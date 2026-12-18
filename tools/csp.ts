/**
 * Content-Security-Policy delivered through a <meta http-equiv> tag, because GitHub Pages cannot
 * set response headers (spec §2, "Hosting on GitHub Pages").
 */
export const APP_CSP_DIRECTIVES: Record<string, string[]> = {
  'default-src': ["'none'"],
  'script-src': ["'self'", 'https://accounts.google.com/gsi/client'],
  'connect-src': [
    "'self'",
    'https://tasks.googleapis.com',
    'https://www.googleapis.com',
    'https://accounts.google.com',
    'https://graph.microsoft.com',
    'https://login.microsoftonline.com',
  ],
  'frame-src': ['https://accounts.google.com'],
  'img-src': ["'self'", 'data:', 'https://*.googleusercontent.com'],
  // Fluent UI's CSS-in-JS injects inline styles; this trade-off is accepted (spec §2).
  'style-src': ["'self'", "'unsafe-inline'", 'https://accounts.google.com/gsi/style'],
  'font-src': ["'self'", 'data:'],
  'manifest-src': ["'self'"],
  'base-uri': ["'self'"],
  'object-src': ["'none'"],
  'form-action': ["'none'"],
};

export const REDIRECT_CSP_DIRECTIVES: Record<string, string[]> = {
  'default-src': ["'none'"],
  'script-src': ["'self'"],
  'style-src': ["'self'", "'unsafe-inline'"],
  'base-uri': ["'self'"],
  'object-src': ["'none'"],
  'form-action': ["'none'"],
};

export const STATIC_PAGE_CSP_DIRECTIVES: Record<string, string[]> = {
  'default-src': ["'none'"],
  'style-src': ["'self'", "'unsafe-inline'"],
  'img-src': ["'self'", 'data:'],
  'base-uri': ["'none'"],
  'object-src': ["'none'"],
  'form-action': ["'none'"],
};

export function serializeCsp(directives: Record<string, string[]>): string {
  return Object.entries(directives)
    .map(([name, values]) => `${name} ${values.join(' ')}`)
    .join('; ');
}
