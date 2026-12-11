export function Logo({ small = false }: { small?: boolean }) {
  return (
    <span className={`inline-flex items-center gap-2 font-semibold tracking-tight ${small ? "text-base" : "text-2xl"}`}>
      <svg aria-hidden="true" viewBox="0 0 24 24" className={small ? "h-5 w-5" : "h-7 w-7"} fill="none">
        <path d="M6 3h8l4 4v14H6z" className="fill-accent-soft stroke-accent" strokeWidth="1.6" strokeLinejoin="round" />
        <path d="M9 11h6M9 14h6M9 17h3" className="stroke-accent" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
      Papertrail
    </span>
  );
}
