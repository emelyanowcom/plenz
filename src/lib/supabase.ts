import { createClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL || "https://lduzgnzyvgnafxqerzrf.supabase.co";
// Publishable key: safe to ship to the browser; data is protected by RLS (owner_id = auth.uid()).
const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || "sb_publishable_lNGfDr1L7CKO0S3BQfI2jw_BXCNST2x";

export const supabase = createClient(url, key);
