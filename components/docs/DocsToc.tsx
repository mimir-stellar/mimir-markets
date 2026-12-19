"use client";

import { useEffect, useState } from "react";
import { DOCS_ANCHORS, DOCS_SECTION_TITLES } from "./anchors";

/**
 * Left-rail table of contents. Sticky on desktop so it stays in view while the
 * article scrolls; a collapsible panel on mobile. A single IntersectionObserver
 * highlights the section currently being read.
 */
export function DocsToc() {
  const [active, setActive] = useState<string>(DOCS_ANCHORS[0]);

  useEffect(() => {
    // Smooth anchor scrolling, scoped to this page and restored on unmount.
    const root = document.documentElement;
    const previous = root.style.scrollBehavior;
    root.style.scrollBehavior = "smooth";

    // ponytail: one observer over all sections. The rootMargin narrows the
    // "active" band to the upper viewport so the highlight tracks reading
    // position; a scroll-direction state machine would be more code for the
    // same visible result.
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) setActive(entry.target.id);
        }
      },
      { rootMargin: "-15% 0px -75% 0px" },
    );
    for (const id of DOCS_ANCHORS) {
      const el = document.getElementById(id);
      if (el) observer.observe(el);
    }
    return () => {
      root.style.scrollBehavior = previous;
      observer.disconnect();
    };
  }, []);

  const list = (
    <ul>
      {DOCS_ANCHORS.map((id, index) => (
        <li key={id}>
          <a
            href={`#${id}`}
            aria-current={active === id ? "true" : undefined}
            title={DOCS_SECTION_TITLES[id]}
            className={`block truncate border-l-2 py-[3px] pl-3 text-[12px] transition-[color,border-color,transform,background-color] duration-200 ease-out ${
              active === id
                ? "translate-x-0.5 border-pv-emerald bg-pv-emerald/[0.06] font-semibold text-pv-text"
                : "border-pv-border/30 text-pv-muted hover:border-pv-emerald/60 hover:text-pv-text"
            }`}
          >
            <span className="mr-2 font-mono text-[10px] text-pv-emerald/80">
              {String(index + 1).padStart(2, "0")}
            </span>
            {DOCS_SECTION_TITLES[id]}
          </a>
        </li>
      ))}
    </ul>
  );

  return (
    <>
      <details className="mb-8 rounded-2xl border border-pv-border/30 bg-pv-surface/40 p-4 lg:hidden">
        <summary className="cursor-pointer text-[10px] font-bold uppercase tracking-[0.22em] text-pv-muted">
          Contents
        </summary>
        <div className="mt-3">{list}</div>
      </details>
      {/*
        Three layouts, because "beside the article" only exists at some widths:

          < lg          the collapsible panel above — no room for a rail at all
          lg → 1760px   a sticky rail in the flow, to the RIGHT of the article
          ≥ 1760px      fixed in the right margin, clear of the blueprint rules

        1760px is where the margin outside the 1200px column finally exceeds the
        rail's own width; below that, escaping the column would put the contents
        on top of the text it indexes.
      */}
      <nav
        aria-label="Table of contents"
        className="sticky top-24 hidden max-h-[calc(100vh-7rem)] w-64 overflow-y-auto overflow-x-hidden overscroll-contain pb-4 pl-2
                   animate-[docs-toc-in_400ms_ease-out_both]
                   lg:block
                   min-[1760px]:fixed min-[1760px]:right-[max(1.5rem,calc((100vw-1200px)/2-17rem))] min-[1760px]:top-52 min-[1760px]:max-h-[calc(100vh-16rem)]"
      >
        <p className="mb-3 text-[10px] font-bold uppercase tracking-[0.22em] text-pv-muted">Contents</p>
        {list}
      </nav>
    </>
  );
}
