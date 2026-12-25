/**
 * Deep link from a dashboard value into the raw logs at /hunt?q=...
 * Every query passed here must be a string that verifiably matches live
 * FortiOS log text (key=value substrings): a link that opens an empty hunt
 * reads as a broken site, not an empty result.
 */
export default function HuntLink({
  q,
  className = "",
  children,
}: {
  q: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <a
      href={`/hunt?q=${encodeURIComponent(q)}`}
      title={`hunt the raw logs: ${q}`}
      className={`underline decoration-dotted decoration-emerald-800 hover:text-amber-300 hover:decoration-amber-400 ${className}`}
    >
      {children}
    </a>
  );
}
