import { Fragment } from "react";
import { Link } from "react-router-dom";

/**
 * Plain text from event/, with links written [like this](/dataset). Nothing
 * else is markup, so a settings file can't break the page.
 */
export default function RichText({ text, className = "" }: { text: string; className?: string }) {
  const parts = text.split(/(\[[^\]]+\]\((?:https?:\/\/|\/)[^)\s]*\))/g);
  const cls = `underline decoration-dotted hover:text-amber-300 ${className}`;
  return (
    <>
      {parts.map((p, i) => {
        const m = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(p);
        if (!m) return <Fragment key={i}>{p}</Fragment>;
        const [, label, href] = m;
        return href.startsWith("/") && !href.startsWith("/api/") ? (
          <Link key={i} to={href} className={cls}>{label}</Link>
        ) : (
          <a key={i} href={href} className={cls} rel="noopener noreferrer">{label}</a>
        );
      })}
    </>
  );
}
