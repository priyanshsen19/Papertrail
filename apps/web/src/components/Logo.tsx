/**
 * The Papertrail mark: a page with a dotted trail leading from it to a point,
 * an answer traced back to its source.
 */
export function LogoMark({ className = "h-7 w-7", inverted = false }: { className?: string; inverted?: boolean }) {
  const page = inverted ? "fill-white/10 stroke-white" : "fill-accent-soft stroke-accent";
  const ink = inverted ? "stroke-white" : "stroke-accent";
  const dot = inverted ? "fill-marker" : "fill-marker-deep";
  return (
    <svg aria-hidden="true" viewBox="0 0 32 32" className={className} fill="none">
      <path d="M5 3.5h12l5 5v15H5z" className={page} strokeWidth="1.8" strokeLinejoin="round" />
      <path d="M17 3.5v5h5" className={ink} strokeWidth="1.8" strokeLinejoin="round" />
      <path d="M9 12h9M9 15.5h9M9 19h5" className={ink} strokeWidth="1.8" strokeLinecap="round" />
      <path d="M22 23.5c3 0 5 1.5 5 4" className={ink} strokeWidth="1.8" strokeLinecap="round" strokeDasharray="0.5 3.2" />
      <circle cx="27" cy="28.3" r="2.3" className={dot} />
    </svg>
  );
}

export function Logo({ small = false, inverted = false }: { small?: boolean; inverted?: boolean }) {
  return (
    <span
      className={`inline-flex items-center gap-2 font-serif font-semibold tracking-tight ${small ? "text-lg" : "text-2xl"} ${
        inverted ? "text-white" : "text-ink"
      }`}
    >
      <LogoMark className={small ? "h-6 w-6" : "h-8 w-8"} inverted={inverted} />
      Papertrail
    </span>
  );
}
