import { API_BASE } from "./config";
import { supabase } from "./supabase";
import type { Draw, Eligible, Live, Me, Member, MemberSales, Receipt, RulesInput, Standings } from "./types";

/** The server answered and definitely did not apply the request (4xx with a Thai message). */
export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

/** We cannot know whether the server applied the request (network failure, timeout, 5xx, garbled reply). */
export class AmbiguousError extends Error {}

type Opts = { method?: string; body?: unknown; timeoutMs?: number };

async function request<T>(path: string, { method = "GET", body, timeoutMs = 15000 }: Opts = {}): Promise<T> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new ApiError(401, "unauthenticated", "กรุณาเข้าสู่ระบบ");

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
      cache: "no-store",
    });
  } catch {
    throw new AmbiguousError("เชื่อมต่อเซิร์ฟเวอร์ไม่ได้");
  } finally {
    clearTimeout(timer);
  }
  let payload: any = null;
  try {
    payload = await res.json();
  } catch {
    payload = null;
  }
  if (res.ok && payload !== null) return payload as T;
  if (res.status >= 500 || res.status === 408 || res.status === 429 || payload === null || res.ok) {
    throw new AmbiguousError("เซิร์ฟเวอร์ไม่ตอบกลับตามปกติ");
  }
  throw new ApiError(res.status, payload.code ?? "error", payload.message ?? "เกิดข้อผิดพลาด");
}

const c = (id: string) => `/api/campaigns/${encodeURIComponent(id)}`;

export const api = {
  me: () => request<Me>("/api/me"),
  join: (display_name: string) =>
    request<{ campaign_id: string }>("/api/join", { method: "POST", body: { display_name } }),
  members: (cid: string) => request<{ members: Member[] }>(`${c(cid)}/members`),
  setMember: (cid: string, userId: string, display_name: string, team: string) =>
    request<unknown>(`${c(cid)}/members/${encodeURIComponent(userId)}`, { method: "PUT", body: { display_name, team } }),
  /** Organizer: create a sign-in account, add it to the campaign, optionally with an opening sale. */
  createAccount: (cid: string, body: { email: string; password: string; display_name: string; team: string; amount: string | null }) =>
    request<MemberSales & { email: string; live: Live }>(`${c(cid)}/accounts`, { method: "POST", body }),
  memberSales: (cid: string, userId: string) =>
    request<MemberSales>(`${c(cid)}/members/${encodeURIComponent(userId)}/sales`),
  /** Organizer: set one receipt's amount, or add it for that person with a new request id. Retry-safe. */
  setMemberSale: (cid: string, userId: string, request_id: string, amount: string) =>
    request<MemberSales & { live: Live }>(
      `${c(cid)}/members/${encodeURIComponent(userId)}/sales/${encodeURIComponent(request_id)}`,
      { method: "PUT", body: { amount } },
    ),
  /** Organizer: delete one receipt. Retry-safe. */
  deleteMemberSale: (cid: string, userId: string, request_id: string) =>
    request<MemberSales & { live: Live }>(
      `${c(cid)}/members/${encodeURIComponent(userId)}/sales/${encodeURIComponent(request_id)}`,
      { method: "DELETE" },
    ),
  recordSale: (cid: string, request_id: string, amount: string) =>
    request<{ receipt: Receipt }>(`${c(cid)}/sales`, { method: "POST", body: { request_id, amount } }),
  mySales: (cid: string) => request<{ receipts: Receipt[] }>(`${c(cid)}/sales/mine`),
  standings: (cid: string) => request<Standings>(`${c(cid)}/standings`),
  live: (cid: string) => request<Live>(`${c(cid)}/live`, { timeoutMs: 8000 }),
  eligible: (cid: string) =>
    request<{ eligible: Eligible[]; total_tickets: number; excluded: Eligible[] }>(`${c(cid)}/eligible`),
  setExcluded: (cid: string, userId: string, excluded: boolean) =>
    request<{ user_id: string; excluded: boolean; live: Live }>(`${c(cid)}/excluded/${encodeURIComponent(userId)}`, {
      method: "PUT",
      body: { excluded },
    }),
  spin: (cid: string, prize_no: number) =>
    request<{ draw: Draw; live: Live }>(`${c(cid)}/spin`, { method: "POST", body: { prize_no } }),
  setRules: (cid: string, rules: RulesInput) =>
    request<{ live: Live }>(`${c(cid)}/rules`, { method: "PUT", body: rules }),
  resetGoal: (cid: string, restart: boolean) =>
    request<{ live: Live }>(`${c(cid)}/goal/reset`, { method: "POST", body: { restart } }),
  resetDraws: (cid: string) => request<{ cleared: number; live: Live }>(`${c(cid)}/draws/reset`, { method: "POST" }),
};

export function errorText(e: unknown): string {
  if (e instanceof ApiError || e instanceof AmbiguousError) return e.message;
  return "เกิดข้อผิดพลาดที่ไม่คาดคิด";
}
