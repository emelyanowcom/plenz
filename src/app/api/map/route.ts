import { NextResponse } from "next/server";
import { llmJSON } from "@/lib/llm";
import { guardQuota } from "@/lib/quota";

export const maxDuration = 60;

export type Mapping = {
  source_kind: "bank" | "processor" | "pos" | "other";
  source_name: string;
  date_col: string;
  description_col: string | null;
  amount_col: string;
  fee_col: string | null;
  invert_sign: boolean;
  default_description: string;
};

export async function POST(req: Request) {
  const blocked = await guardQuota(req, "map");
  if (blocked) return blocked;
  const { fileName, headers, rows } = await req.json();
  const system = `You map columns of financial exports (bank statements, Stripe/Square/PayPal/Shopify exports, spreadsheets) to a standard ledger.
Return JSON: {"source_kind":"bank|processor|pos|other","source_name":"e.g. Chase checking / Stripe / Square","date_col":"<header>","description_col":"<header or null>","amount_col":"<header>","fee_col":"<header or null>","invert_sign":boolean,"default_description":"text used when description_col is null"}
Rules:
- amount_col must be the GROSS amount for processor/POS exports (money customers paid), e.g. "Amount" or "Gross Sales". For bank statements it is the signed amount.
- fee_col: processor/POS fee column if present, else null.
- invert_sign: true only if money IN is shown as negative.
- Use header names exactly as given.`;
  const user = `File: ${fileName}\nHeaders: ${JSON.stringify(headers)}\nSample rows: ${JSON.stringify(rows)}`;
  try {
    const mapping = await llmJSON<Mapping>(system, user);
    return NextResponse.json({ mapping });
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}
