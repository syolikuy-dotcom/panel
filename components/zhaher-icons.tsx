import React from 'react';

export interface ZhIconProps {
  className?: string;
  size?: number;
}

const baseSvgProps = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2.1,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true as const,
};

export function ZhIconServer({ className = 'w-5 h-5' }: ZhIconProps) {
  return (
    <svg {...baseSvgProps} className={className}>
      <rect x="3" y="3" width="18" height="7" rx="2" />
      <rect x="3" y="14" width="18" height="7" rx="2" />
      <path d="M7 6.5h.01M7 17.5h.01" />
    </svg>
  );
}

export function ZhIconTerminal({ className = 'w-5 h-5' }: ZhIconProps) {
  return (
    <svg {...baseSvgProps} className={className}>
      <rect x="3" y="4" width="18" height="16" rx="3" />
      <path d="M7 9l4 3-4 3M13 15h4" />
    </svg>
  );
}

export function ZhIconFile({ className = 'w-5 h-5' }: ZhIconProps) {
  return (
    <svg {...baseSvgProps} className={className}>
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <path d="M14 2v6h6M8 13h8M8 17h6" />
    </svg>
  );
}

export function ZhIconClock({ className = 'w-5 h-5' }: ZhIconProps) {
  return (
    <svg {...baseSvgProps} className={className}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </svg>
  );
}

export function ZhIconActivity({ className = 'w-5 h-5' }: ZhIconProps) {
  return (
    <svg {...baseSvgProps} className={className}>
      <path d="M3 12h4l2.5-6 4 12 2.5-6H21" />
    </svg>
  );
}

export function ZhIconGear({ className = 'w-5 h-5' }: ZhIconProps) {
  return (
    <svg {...baseSvgProps} className={className}>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1" />
    </svg>
  );
}

export function ZhIconShield({ className = 'w-5 h-5' }: ZhIconProps) {
  return (
    <svg {...baseSvgProps} className={className}>
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
    </svg>
  );
}

export function ZhIconCrown({ className = 'w-5 h-5' }: ZhIconProps) {
  return (
    <svg {...baseSvgProps} className={className}>
      <path d="M3 8l4.5 4L12 5l4.5 7L21 8l-2 11H5z" />
      <path d="M5 22h14" />
    </svg>
  );
}

export function ZhIconChart({ className = 'w-5 h-5' }: ZhIconProps) {
  return (
    <svg {...baseSvgProps} className={className}>
      <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />
    </svg>
  );
}

export function ZhIconBolt({ className = 'w-5 h-5' }: ZhIconProps) {
  return (
    <svg {...baseSvgProps} className={className}>
      <path d="M13 2L4 14h7l-1 8 9-12h-7z" />
    </svg>
  );
}

export function ZhIconGrid({ className = 'w-5 h-5' }: ZhIconProps) {
  return (
    <svg {...baseSvgProps} className={className}>
      <rect x="3" y="3" width="7" height="7" rx="2" />
      <rect x="14" y="3" width="7" height="7" rx="2" />
      <rect x="3" y="14" width="7" height="7" rx="2" />
      <rect x="14" y="14" width="7" height="7" rx="2" />
    </svg>
  );
}

export function ZhIconUsers({ className = 'w-5 h-5' }: ZhIconProps) {
  return (
    <svg {...baseSvgProps} className={className}>
      <circle cx="9" cy="8" r="3.5" />
      <path d="M2 20a7 7 0 0 1 14 0" />
      <circle cx="17" cy="9" r="2.8" />
      <path d="M17 14a5.5 5.5 0 0 1 5 5.5" />
    </svg>
  );
}

export function ZhIconUser({ className = 'w-5 h-5' }: ZhIconProps) {
  return (
    <svg {...baseSvgProps} className={className}>
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21a8 8 0 0 1 16 0" />
    </svg>
  );
}

export function ZhIconKey({ className = 'w-5 h-5' }: ZhIconProps) {
  return (
    <svg {...baseSvgProps} className={className}>
      <circle cx="7.5" cy="15.5" r="4.5" />
      <path d="M11 12l9-9M17 6l3 3M15 8l2 2" />
    </svg>
  );
}

export function ZhIconPlus({ className = 'w-5 h-5' }: ZhIconProps) {
  return (
    <svg {...baseSvgProps} className={className}>
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

export function ZhIconRefresh({ className = 'w-5 h-5' }: ZhIconProps) {
  return (
    <svg {...baseSvgProps} className={className}>
      <path d="M21 12a9 9 0 1 1-3-6.7M21 4v5h-5" />
    </svg>
  );
}

export function ZhIconSearch({ className = 'w-5 h-5' }: ZhIconProps) {
  return (
    <svg {...baseSvgProps} className={className}>
      <circle cx="11" cy="11" r="7" />
      <path d="M20 20l-3.5-3.5" />
    </svg>
  );
}

export function ZhIconSun({ className = 'w-5 h-5' }: ZhIconProps) {
  return (
    <svg {...baseSvgProps} className={className}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </svg>
  );
}

export function ZhIconMoon({ className = 'w-5 h-5' }: ZhIconProps) {
  return (
    <svg {...baseSvgProps} className={className}>
      <path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z" />
    </svg>
  );
}

export function ZhIconPalette({ className = 'w-5 h-5' }: ZhIconProps) {
  return (
    <svg {...baseSvgProps} className={className}>
      <path d="M12 3a9 9 0 0 0 0 18c1.4 0 2-1 1.6-2.2-.4-1.2.4-2.3 1.7-2.3H18a3 3 0 0 0 3-3A9 9 0 0 0 12 3z" />
      <circle cx="7.5" cy="11" r="1" />
      <circle cx="10" cy="7" r="1" />
      <circle cx="15" cy="7" r="1" />
    </svg>
  );
}

export function ZhIconAlert({ className = 'w-5 h-5' }: ZhIconProps) {
  return (
    <svg {...baseSvgProps} className={className}>
      <path d="M12 3l9.5 16.5H2.5z" />
      <path d="M12 9v4.5M12 16.6v.05" />
    </svg>
  );
}

export function ZhIconLock({ className = 'w-5 h-5' }: ZhIconProps) {
  return (
    <svg {...baseSvgProps} className={className}>
      <rect x="4" y="11" width="16" height="10" rx="2" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
    </svg>
  );
}

export function ZhIconLogout({ className = 'w-5 h-5' }: ZhIconProps) {
  return (
    <svg {...baseSvgProps} className={className}>
      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
      <path d="M16 17l5-5-5-5M21 12H9" />
    </svg>
  );
}

export function ZhIconVerifiedBadge({ className = 'w-4 h-4' }: ZhIconProps) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-label="Terverifikasi">
      <path
        fill="currentColor"
        d="M12 1.8l2.6 1.9 3.2-.2 1 3 2.7 1.8-.9 3.1.9 3.1-2.7 1.8-1 3-3.2-.2L12 22.2l-2.6-1.9-3.2.2-1-3-2.7-1.8.9-3.1-.9-3.1 2.7-1.8 1-3 3.2.2z"
      />
      <path
        d="M8 12.2l2.6 2.6L16.2 9"
        fill="none"
        stroke="#fff"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function ZhIconOwnerBadge({ className = 'w-4 h-4' }: ZhIconProps) {
  return (
    <span className="zh-vb-owner" title="Administrator Panel">
      <svg viewBox="0 0 24 24" className={className}>
        <path
          fill="currentColor"
          d="M12 1.6l2.9 2 3.5-.2 1.1 3.3 2.9 2-1 3.3 1 3.3-2.9 2-1.1 3.3-3.5-.2-2.9 2-2.9-2-3.5.2-1.1-3.3-2.9-2 1-3.3-1-3.3 2.9-2L6.1 3.4l3.5.2z"
        />
        <path
          d="M7.9 12.2l2.7 2.7 5.5-5.6"
          fill="none"
          stroke="#3a2600"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}

export function ZhIconBrandLogo({ className = 'w-7 h-7' }: ZhIconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2.35}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M4.2 7.5L7.6 17.5L12 10.2L16.4 17.5L19.8 7.5" />
      <circle cx="19.6" cy="4.8" r="1.65" fill="#ffdd57" stroke="currentColor" strokeWidth="1.35" />
      <path d="M6.4 4.8C9.1 3.3 12.8 3.2 15.6 4.4" strokeOpacity="0.65" strokeWidth={1.65} />
    </svg>
  );
}

export function ZhIconChat({ className = 'w-5 h-5' }: ZhIconProps) {
  return (
    <svg {...baseSvgProps} className={className}>
      <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
      <path d="M8.5 11.5h.01M12 11.5h.01M15.5 11.5h.01" strokeWidth={2.6} />
    </svg>
  );
}

export function ZhIconPin({ className = 'w-4 h-4' }: ZhIconProps) {
  return (
    <svg {...baseSvgProps} className={className}>
      <path d="M12 17v5M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
    </svg>
  );
}

export function ZhIconSend({ className = 'w-4 h-4' }: ZhIconProps) {
  return (
    <svg {...baseSvgProps} className={className}>
      <path d="M22 2L11 13" />
      <path d="M22 2l-7 20-4-9-9-4 20-7z" />
    </svg>
  );
}
