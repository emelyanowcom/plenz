export type Group = "Revenue" | "COGS" | "OpEx" | "Excluded";

export const CATEGORIES: { name: string; group: Group }[] = [
  { name: "Sales revenue", group: "Revenue" },
  { name: "Wholesale revenue", group: "Revenue" },
  { name: "Other income", group: "Revenue" },
  { name: "Cost of goods sold", group: "COGS" },
  { name: "Packaging & supplies", group: "COGS" },
  { name: "Payroll", group: "OpEx" },
  { name: "Payroll taxes", group: "OpEx" },
  { name: "Contractors", group: "OpEx" },
  { name: "Rent", group: "OpEx" },
  { name: "Utilities", group: "OpEx" },
  { name: "Marketing", group: "OpEx" },
  { name: "Software & subscriptions", group: "OpEx" },
  { name: "Payment processing fees", group: "OpEx" },
  { name: "Insurance", group: "OpEx" },
  { name: "Repairs & equipment", group: "OpEx" },
  { name: "Office & misc", group: "OpEx" },
  { name: "Transfer / payout (not P&L)", group: "Excluded" },
  { name: "Owner draw", group: "Excluded" },
  { name: "Owner contribution", group: "Excluded" },
  { name: "Loan payment", group: "Excluded" },
];

export const CATEGORY_NAMES = CATEGORIES.map((c) => c.name);
export const groupOf = (cat?: string | null): Group | null =>
  CATEGORIES.find((c) => c.name === cat)?.group ?? null;

/** Normalize a raw bank description into a stable counterparty key used for rules ("memory"). */
export function counterpartyKey(desc: string): string {
  const words = (desc || "")
    .toLowerCase()
    .replace(/[*#,]/g, " ")
    .split(/\s+/)
    .filter((w) => w && !/\d/.test(w) && w.length > 1);
  return words.slice(0, 5).join(" ") || (desc || "").toLowerCase().slice(0, 30);
}

export function parseDate(v: unknown): string | null {
  if (v == null || v === "") return null;
  if (typeof v === "number") {
    // Excel serial date
    const d = new Date(Math.round((v - 25569) * 86400 * 1000));
    return d.toISOString().slice(0, 10);
  }
  const s = String(v).trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
  if (m) {
    const y = m[3].length === 2 ? "20" + m[3] : m[3];
    return `${y}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
  }
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

export function parseAmount(v: unknown): number | null {
  if (v == null || v === "") return null;
  if (typeof v === "number") return v;
  let s = String(v).trim();
  const neg = /^\(.*\)$/.test(s) || s.startsWith("-");
  s = s.replace(/[^0-9.]/g, "");
  if (!s) return null;
  const n = parseFloat(s);
  return isNaN(n) ? null : neg ? -n : n;
}
