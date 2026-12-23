import { useId } from "react";

type BrandMarkProps = {
  size?: number;
  className?: string;
  title?: string;
  /** Full-color tile (sidebar / hero) vs currentColor mono. */
  tone?: "color" | "mono";
};

/** Inline SVG so the mark stays sharp at favicon and sidebar sizes. */
export function BrandMark({ size = 28, className = "", title = "AIdversary", tone = "color" }: BrandMarkProps) {
  const gradId = useId().replace(/:/g, "");

  if (tone === "mono") {
    return (
      <svg
        className={`brand-glyph ${className}`.trim()}
        width={size}
        height={size}
        viewBox="0 0 64 64"
        fill="none"
        role="img"
        aria-label={title}
      >
        <title>{title}</title>
        <path
          fill="currentColor"
          d="M32 8 L52 52 H43.4 L39.2 41.2 H24.8 L20.6 52 H12 Z M26.2 35.2 H37.8 L32 20.4 Z"
        />
        <path fill="currentColor" opacity="0.55" d="M16 29.2 L48 22.4 L49.4 27.4 L17.4 34.2 Z" />
        <circle cx="49" cy="15" r="3.4" fill="currentColor" />
      </svg>
    );
  }

  return (
    <svg
      className={`brand-glyph ${className}`.trim()}
      width={size}
      height={size}
      viewBox="0 0 64 64"
      role="img"
      aria-label={title}
    >
      <title>{title}</title>
      <defs>
        <linearGradient id={gradId} x1="8" y1="4" x2="56" y2="60" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#7A64D8" />
          <stop offset="55%" stopColor="#5A43D1" />
          <stop offset="100%" stopColor="#2FCEB0" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="16" fill={`url(#${gradId})`} />
      <path
        fill="#FFFFFF"
        d="M32 12 L50 50 H42.2 L38.4 40.4 H25.6 L21.8 50 H14 Z M27.4 34.2 H36.6 L32 22.6 Z"
      />
      <path fill="#2FCEB0" d="M18 28.5 L46 22.5 L47.2 27.2 L19.2 33.2 Z" />
      <circle cx="48.5" cy="16.5" r="3.2" fill="#FFFFFF" opacity="0.92" />
      <circle cx="48.5" cy="16.5" r="1.35" fill="#2FCEB0" />
    </svg>
  );
}
