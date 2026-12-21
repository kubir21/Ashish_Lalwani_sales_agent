/**
 * Employee levels, limited to the values Apollo accepts in `person_seniorities[]`
 * (https://docs.apollo.io/reference/people-api-search).
 */
const LEVELS: Array<[code: string, label: string, aliases: string[]]> = [
  ["owner", "Owner", ["proprietor"]],
  ["founder", "Founder", ["co-founder", "cofounder"]],
  ["c_suite", "CXO / C-suite", ["cxo", "c-level", "c level", "c suite", "c-suite", "chief", "ceo", "cfo", "coo", "cto", "cmo"]],
  ["partner", "Partner", []],
  ["vp", "VP", ["vice president"]],
  ["head", "Head", ["head of department"]],
  ["director", "Director", []],
  ["manager", "Manager", []],
  ["senior", "Senior", []],
  ["entry", "Entry level", ["entry", "junior"]],
  ["intern", "Intern", []],
];

export const LEVEL_LABELS = LEVELS.map(([, label]) => label);
export const DEFAULT_LEVEL_CODES = ["founder", "owner", "c_suite", "partner", "vp", "director"];

/** Typed text or a label to Apollo's code; null when Apollo has no such level. */
export function toLevelCode(input: string): string | null {
  const t = input.trim().toLowerCase().replace(/s$/, "");
  const match = LEVELS.find(([code, label, aliases]) =>
    [code, label.toLowerCase(), ...aliases].some((n) => n === t || n === input.trim().toLowerCase())
  );
  return match ? match[0] : null;
}

export function levelLabel(code: string): string {
  return LEVELS.find(([c]) => c === code)?.[1] ?? code;
}

/** "real estate companies in Delhi" + [c_suite, founder] -> "... in Delhi [c_suite+founder]" */
export function withLevels(query: string, codes: string[]): string {
  // "+" and not ",": the Auto-Pilot box splits targets on commas.
  return codes.length ? `${query} [${codes.join("+")}]` : query;
}

export function splitLevels(query: string): { text: string; codes: string[] } {
  const match = query.match(/^(.*?)\s*\[([a-z_+]*)\]\s*$/i);
  if (!match) return { text: query.trim(), codes: [] };
  const codes = match[2]
    .toLowerCase()
    .split("+")
    .filter((c) => LEVELS.some(([code]) => code === c));
  return { text: match[1].trim(), codes };
}
