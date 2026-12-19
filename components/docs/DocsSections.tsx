import type { ReactNode } from "react";
import { DOCS_ANCHORS, type DocsAnchor } from "./anchors";

/**
 * A numbered section. The number is looked up from DOCS_ANCHORS rather than
 * passed in: it was previously written in both places, so inserting a section
 * meant renumbering every later one by hand and the sidebar silently drifting
 * out of step with the headings.
 */
function sectionNumber(id: DocsAnchor): string {
  const index = DOCS_ANCHORS.indexOf(id);
  return index < 0 ? "" : String(index + 1).padStart(2, "0");
}

export function DocsSection({ id, title, children }: { id: DocsAnchor; title: string; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-24 space-y-6">
      <header className="space-y-1.5">
        <p className="text-[10px] font-bold uppercase tracking-[0.22em] text-pv-emerald">{sectionNumber(id)}</p>
        <h2 className="text-2xl font-bold tracking-tight text-pv-text sm:text-3xl">{title}</h2>
      </header>
      <div className="space-y-5 text-[15px] leading-relaxed text-pv-text/85">{children}</div>
    </section>
  );
}
