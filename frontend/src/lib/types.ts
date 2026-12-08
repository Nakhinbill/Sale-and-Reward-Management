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
  /** Taken out of the wheel by the organizer: still listed, but not drawn and not in the team total. */
  excluded: boolean;
};

/** One prize of the campaign's list, drawn in prize_no order. `goal`: the team total must be MORE than it. */
export type PrizeRule = { prize_no: number; name: string; baht: number; goal: string | null; unlocked: boolean };

export type Rules = { first_ticket_at: string; ticket_step: string; prizes: PrizeRule[] };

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
    excluded: boolean;
  };
  /** `ratio` and each goal's `position` are relative to the biggest goal (one bar with markers). */
  progress: {
    total: string;
    /** Set after an organizer goal reset: only sales from this time on count. */
    since: string | null;
    target: string | null;
    bonus_unlocked: boolean;
    ratio: number;
    goals: (PrizeRule & { position: number })[];
  };
};

export type PoolEntry = { user_id: string; name: string; tickets: number };

export type Draw = {
  id: string;
  prize_no: number;
  prize_baht: number;
  prize_name: string;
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
  /** Team total that counts towards prize goals (people taken out of the wheel don't count). */
  total: string;
  /** null: every sale counts towards goals; else only sales from this time (organizer goal reset). */
  goal_since: string | null;
  sales_count: number;
  member_count: number;
  excluded_count: number;
  rules: Rules;
  draws: Draw[];
  next: {
    state: NextState;
    prize_no: number | null;
    prize_baht: number | null;
    prize_name: string | null;
    goal: string | null;
    available_at: string | null;
    remaining_eligible: number;
  };
};

export type Member = {
  user_id: string;
  display_name: string;
  team: string;
  total: string;
  tickets: number;
  excluded: boolean;
};

export type RulesInput = {
  first_ticket_at: string;
  ticket_step: string;
  prizes: { name: string; baht: number; goal: string | null }[];
};
export type Eligible = { user_id: string; display_name: string; team: string; tickets: number };
