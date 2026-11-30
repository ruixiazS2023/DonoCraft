import type { SVGProps } from 'react';

// The headphones stay still while the donut turns around its own center.
export function DonoIcon({ size = 20, spinning = false, ...props }: SVGProps<SVGSVGElement> & { size?: number; spinning?: boolean }) {
  return <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 40 40" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" {...props}>
    <g className={`dono-ring${spinning ? ' is-spinning' : ''}`}>
      <path d="M27 8.875644C25.32 9.333333 24.853333 11.573333 26.253333 12.88C25.04 14.56 26.44 16.706667 28.4 16.426667C28.12 18.48 30.36 19.88 33.787308 18.568925A14 14 0 1 1 27 8.875644Z" />
      <circle cx="20" cy="21" r="5.77" />
      <g className="dono-sprinkles" fill="currentColor" stroke="none" aria-hidden="true">
        <rect x="11.1" y="16.3" width="3.2" height="1.1" rx="0.55" transform="rotate(-28 12.7 16.85)" />
        <rect x="13.2" y="25.7" width="3.1" height="1.1" rx="0.55" transform="rotate(34 14.75 26.25)" />
        <rect x="18.4" y="28.4" width="3.4" height="1.1" rx="0.55" transform="rotate(-12 20.1 28.95)" />
        <rect x="25.8" y="26.2" width="3.1" height="1.1" rx="0.55" transform="rotate(27 27.35 26.75)" />
        <rect x="27.2" y="17.1" width="3.2" height="1.1" rx="0.55" transform="rotate(-35 28.8 17.65)" />
        <rect x="21.8" y="12.8" width="3.1" height="1.1" rx="0.55" transform="rotate(42 23.35 13.35)" />
      </g>
    </g>
    <g className="dono-headphones">
      <path d="M4 20V18C4 9.2 11.2 2 20 2S36 9.2 36 18V20" />
      <rect x="2" y="20" width="4" height="8" rx="2" />
      <rect x="34" y="20" width="4" height="8" rx="2" />
    </g>
  </svg>;
}
