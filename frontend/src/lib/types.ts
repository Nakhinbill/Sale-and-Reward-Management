// Money values are exact decimal strings from the server ("43000.00"); never convert them to floats.

export type Campaign = {
  id: string;
  name: string;
  created_at: string;
  frozen_at: string | null;
  is_member?: boolean;
  display_name?: string | null;
  team?: string | null;
};

export type Me = {
  user_id: string;
  is_organizer: boolean;
  server_time: string;
  campaigns: Campaign[];
};

export type Receipt = { campaign_id: string; request_id: string; amount: string; recorded_at: string };

export type StandingRow = {
  user_id: string;
  display_name: string;
  team: string;
  total: string;
  tickets: number;
  rank: number;
  is_me: boolean;
};

export type Standings = {
  campaign: Campaign;
  rows: StandingRow[];
  me: null | {
    total: string;
    tickets: number;
    rank: number;
    next_ticket_at: string;
    remaining_to_next: string;
    step_progress: number;
  };
  progress: { total: string; target: string; bonus_unlocked: boolean; ratio: number };
};

export type PoolEntry = { user_id: string; name: string; tickets: number };

export type Draw = {
  id: string;
  prize_no: number;
  prize_baht: number;
  winner_id: string;
  winner_name: string;
  winner_team: string;
  pool: PoolEntry[];
  started_at: string;
  reveal_at: string;
};

export type NextState = "ready" | "revealing" | "no_eligible" | "all_won" | "bonus_locked" | "complete";

export type Live = {
  campaign_id: string;
  server_time: string;
  frozen_at: string | null;
  bonus_unlocked: boolean;
  sales_count: number;
  member_count: number;
  excluded_count: number;
  draws: Draw[];
  next: {
    state: NextState;
    prize_no: number | null;
    prize_baht: number | null;
    available_at: string | null;
    remaining_eligible: number;
  };
};

export type Member = { user_id: string; display_name: string; team: string; total: string; tickets: number };
export type Eligible = { user_id: string; display_name: string; team: string; tickets: number };
