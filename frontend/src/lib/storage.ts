// Per-account, per-campaign browser state.

const key = (kind: string, uid: string, cid: string) => `ld:${kind}:${uid}:${cid}`;

function read<T>(store: Storage, k: string): T | null {
  try {
    const v = store.getItem(k);
    return v ? (JSON.parse(v) as T) : null;
  } catch {
    return null;
  }
}
function write(store: Storage, k: string, v: unknown) {
  try {
    if (v === null) store.removeItem(k);
    else store.setItem(k, JSON.stringify(v));
  } catch {
    /* storage full or disabled: the in-memory state still works */
  }
}

/** A sale whose outcome is unknown. Its request_id is reused on every retry and reload. */
export type PendingSale = { request_id: string; amount: string; created_at: number };

export const pendingSale = {
  get: (uid: string, cid: string) => read<PendingSale>(localStorage, key("pending-sale", uid, cid)),
  set: (uid: string, cid: string, p: PendingSale | null) => write(localStorage, key("pending-sale", uid, cid), p),
};

/** Unsent text in the amount field (kept if the draw overlay opens or the page reloads). */
export const draft = {
  get: (uid: string, cid: string) => read<string>(localStorage, key("draft", uid, cid)) ?? "",
  set: (uid: string, cid: string, v: string) => write(localStorage, key("draft", uid, cid), v || null),
};

/** Draw popups already closed by this account in this campaign (deduplicated by draw id). */
export const dismissed = {
  get: (uid: string, cid: string) => new Set(read<string[]>(localStorage, key("dismissed", uid, cid)) ?? []),
  add: (uid: string, cid: string, ids: string[]) => {
    const s = dismissed.get(uid, cid);
    ids.forEach((id) => s.add(id));
    write(localStorage, key("dismissed", uid, cid), [...s]);
  },
};

/** An explicit campaign choice for this browser tab. */
export const chosenCampaign = {
  get: (uid: string) => read<string>(sessionStorage, `ld:campaign:${uid}`),
  set: (uid: string, cid: string | null) => write(sessionStorage, `ld:campaign:${uid}`, cid),
};

export function newUuid(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16)); // non-secure-context fallback (e.g. LAN http)
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
