// Only these fixed diagnostics may travel back to the originating watch.
export const followupReasons = {
  missingId: "Artikel-id saknas. Använd exakt id från artikelns kvitto.",
  published: "Artikeln har redan publicerats. Publicera inte igen.",
  disabled: "Bevakningen tillåter inte uppföljningar.",
  source: "Bevakaren saknar en bekräftad läsning av den publicerade artikeln före överlämningen.",
  editor: "Redaktören saknar en bekräftad läsning av den publicerade artikeln.",
  mismatch: "Artikelns länk eller kategori skiljer sig mellan överlämningen och läsningarna.",
  prior: "Det saknas bekräftelse på att redaktören tidigare publicerat artikeln.",
  fields: "Ändringen innehåller fält som inte får ändras i en nyhetsuppföljning.",
  draft: "Ändringen gäller ett annat artikel-id än det sparade utkastet.",
} as const;

const known = new Set<string>(Object.values(followupReasons));
export function followupReason(error?: string | null) {
  return error && known.has(error) ? error.slice(0, -1) : null;
}
