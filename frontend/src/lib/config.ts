// Everything here is public: the browser only ever gets the Supabase URL + publishable key,
// its own Auth session, and the public API URL.
export const SUPABASE_URL: string = import.meta.env.VITE_SUPABASE_URL ?? "";
export const SUPABASE_PUBLISHABLE_KEY: string = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? "";
export const API_BASE: string = (import.meta.env.VITE_API_BASE_URL ?? "").replace(/\/+$/, "");
export const AUTH_MODE_LABEL: string | undefined = import.meta.env.VITE_AUTH_MODE_LABEL || undefined;

export const POLL_MS = 2000;
