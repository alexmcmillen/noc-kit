import type { ComponentType, ReactNode } from "react";

/**
 * Pages and front page sections that only this conference has: a slide deck, a
 * photo album. `load` keeps a page out of the main download until it is opened.
 */
export type Extras = {
  pages: Array<{ path: string; label: string; load: () => Promise<{ default: ComponentType }> }>;
  /** Shown first on the front page. */
  sections: Array<{ title: string; body: ReactNode }>;
};

export const extras: Extras = { pages: [], sections: [] };
