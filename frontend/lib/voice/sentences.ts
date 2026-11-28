/** Pure sentence splitting for streamed speech (no browser or API imports, so it is unit-testable in node). */

const MAX_CLAUSE = 220;
const ABBREVIATION = /(?:^|\s)(?:dr|mr|mrs|ms|st|vs|jr|sr|inc|ltd|e\.g|i\.e|etc|approx)$/i;

/** Split `text` into finished sentences plus the unfinished remainder. */
export function takeSentences(text: string, final: boolean): [string[], string] {
  const out: string[] = [];
  let start = 0;
  const rx = /([.!?…]+["')\]]*)(\s+)|(\n{2,})/g;
  let m: RegExpExecArray | null;
  while ((m = rx.exec(text))) {
    const end = m.index + (m[1] ? m[1].length : 0);
    const head = text.slice(start, end);
    if (m[1] && !/[!?]$/.test(m[1])) {
      if (ABBREVIATION.test(head.slice(0, -m[1].length)) || /(?:^|\s)[A-Za-z]$/.test(head.slice(0, -m[1].length))) continue;
    }
    if (head.trim()) out.push(head.trim());
    start = m.index + m[0].length;
  }
  let rest = text.slice(start);
  while (!final && rest.length > MAX_CLAUSE) {
    // a very long unfinished sentence: speak up to the last comma so audio does not wait for the full stop
    const cut = Math.max(rest.lastIndexOf(", ", MAX_CLAUSE), rest.lastIndexOf("; ", MAX_CLAUSE));
    if (cut < 60) break;
    out.push(rest.slice(0, cut + 1).trim());
    rest = rest.slice(cut + 2);
  }
  if (final) {
    if (rest.trim()) out.push(rest.trim());
    rest = "";
  }
  return [out, rest];
}
