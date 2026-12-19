import { useId } from 'react';

/** The AltToDo mark (branding/alttodo-logo.svg, simplified like public/favicon.svg). Decorative: the app name is always rendered as text next to it. */
export function LogoMark({ size = 28 }: { size?: number }) {
  const id = useId().replace(/:/g, '');
  const tile = `${id}-tile`;
  const star = `${id}-star`;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      aria-hidden="true"
      focusable="false"
      style={{ flexShrink: 0 }}
    >
      <defs>
        <linearGradient id={tile} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#4338ca" />
          <stop offset="1" stopColor="#0891b2" />
        </linearGradient>
        <linearGradient id={star} x1="0.2" y1="0" x2="0.8" y2="1">
          <stop offset="0" stopColor="#fde68a" />
          <stop offset="1" stopColor="#f59e0b" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="14" fill={`url(#${tile})`} />
      <polygon
        points="32,11 39.1,25.3 54.8,27.6 43.4,38.7 46.1,54.4 32,47 17.9,54.4 20.6,38.7 9.2,27.6 24.9,25.3"
        fill={`url(#${star})`}
        stroke={`url(#${star})`}
        strokeWidth="6"
        strokeLinejoin="round"
      />
      <path
        d="M25.3 36.4l5.2 5.2 9-11.1"
        fill="none"
        stroke="#312e81"
        strokeWidth="6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
