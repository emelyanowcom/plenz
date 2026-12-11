import { createClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL || "https://lduzgnzyvgnafxqerzrf.supabase.co";
const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || "sb_publishable_lNGfDr1L7CKO0S3BQfI2jw_BXCNST2x";

/** Checks the caller's AI quota in Supabase (per user, per IP, global). Returns a response to send if blocked. */
export async function guardQuota(req: Request, kind: string): Promise<NextResponse | null> {
  const token = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) return NextResponse.json({ error: "Sign-in required" }, { status: 401 });
  const ip = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || "unknown";
  const sb = createClient(url, key, { global: { headers: { Authorization: `Bearer ${token}` } } });
  const { data, error } = await sb.rpc("consume_ai_quota", { p_ip: ip, p_kind: kind });
  if (error) return NextResponse.json({ error: "Quota check failed: " + error.message }, { status: 500 });
  if (!data)
    return NextResponse.json(
      { error: "Demo AI limit reached for now. Try again in an hour (it keeps our hackathon credits alive)." },
      { status: 429 },
    );
  return null;
}
