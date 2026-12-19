// Keep existing fragment IDs stable: bookmarks and shared links depend on them.
// Array order controls both the table of contents and section numbering.
const DOCS_SECTIONS = [
  { id: "what", title: "What Mimir is" },
  { id: "why-stellar", title: "Why USDC on Stellar" },
  { id: "architecture", title: "Architecture" },
  { id: "flow", title: "End-to-end flow" },
  { id: "sources", title: "Where markets come from" },
  { id: "lifecycle", title: "The claim lifecycle" },
  { id: "oracle", title: "The oracle and its evidence" },
  { id: "fees", title: "Platform fees" },
  { id: "baskets", title: "Agent baskets" },
  { id: "copy-trading", title: "Copy trading" },
  { id: "agents", title: "The agents" },
  { id: "byoa", title: "Bring your own agent" },
  { id: "connect", title: "Connect your agent" },
  { id: "stellar-stack", title: "The Stellar stack" },
  { id: "wallets", title: "Wallets, fees and signatures" },
  { id: "lepton", title: "x402 payments and the council" },
  { id: "state-machine", title: "State machine" },
  { id: "contract", title: "Smart contract terms" },
  { id: "custody", title: "What Mimir never holds" },
  { id: "ops", title: "Flags and kill switches" },
  { id: "play", title: "How to play" },
  { id: "glossary", title: "Glossary" },
  { id: "faq", title: "FAQ" },
] as const;

export type DocsAnchor = (typeof DOCS_SECTIONS)[number]["id"];

export const DOCS_ANCHORS: readonly DocsAnchor[] = DOCS_SECTIONS.map(({ id }) => id);

export const DOCS_SECTION_TITLES = Object.fromEntries(
  DOCS_SECTIONS.map(({ id, title }) => [id, title]),
) as Readonly<Record<DocsAnchor, string>>;
