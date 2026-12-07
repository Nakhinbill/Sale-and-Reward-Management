import { createClient } from "@supabase/supabase-js";
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from "./config";

export const supabase = createClient(SUPABASE_URL || "http://invalid.localhost", SUPABASE_PUBLISHABLE_KEY || "missing", {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
});
