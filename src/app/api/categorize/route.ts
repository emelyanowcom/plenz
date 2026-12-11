import { NextResponse } from "next/server";
import { llmJSON } from "@/lib/llm";
import { guardQuota } from "@/lib/quota";
import { CATEGORY_NAMES } from "@/lib/categories";

export const maxDuration = 60;

type GroupIn = { key: string; sample: string; count: number; total: number; source: string };
type Out = {
  results: { key: string; category: string; confidence: number; question?: string; options?: string[]; why?: string }[];
};

export async function POST(req: Request) {
  const blocked = await guardQuota(req, "categorize");
  if (blocked) return blocked;
  const { groups, sources, business } = (await req.json()) as { groups: GroupIn[]; sources: string[]; business?: string };
  const system = `You are a meticulous small-business bookkeeper building a P&L.
Allowed categories (use exactly): ${JSON.stringify(CATEGORY_NAMES)}.
Uploaded sources: ${JSON.stringify(sources)}. ${business ? "Business: " + business : ""}
Key bookkeeping rules:
- If a payment processor or POS export (Stripe, Square, PayPal, Shopify) is among the sources, the deposits from that processor in the BANK statement are payouts of revenue already counted from the processor export: categorize them "Transfer / payout (not P&L)" to avoid double counting.
- Transfers to the owner's personal account = "Owner draw". Loan repayments = "Loan payment".
- Payments to individuals via Zelle/Venmo/checks are ambiguous (contractor? employee? owner? loan?) -> low confidence.
For each group return {"key","category","confidence":0..1,"why":"<=12 words"}.
If confidence < 0.75 ALSO return "question": a short, friendly question to the owner in plain English mentioning the counterparty, cadence and amount, and "options": the 3 most likely categories from the allowed list, ordered from most to least likely (use what similar small businesses usually mean by such payments).
Return JSON {"results":[...]} covering every key.`;
  const user = JSON.stringify(groups);
  try {
    const out = await llmJSON<Out>(system, user);
    return NextResponse.json(out);
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}
