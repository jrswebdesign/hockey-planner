/**
 * Referee assignment types (layer on top of match planner).
 */

import type { AgeCategory, ScheduledMatch } from "@/lib/planner/types";

/** Fixed referee labels (not a playing team). */
export type RefereeLabel = "Ouders" | "TVF" | "Sen";

export interface ScheduledMatchWithReferee extends ScheduledMatch {
  /** Display: Ouders | TVF | Sen | team name / teamId of referee team. */
  referee: string;
}

export interface RefereeWarning {
  type:
    | "fallback"
    | "three_assignments"
    | "no_referee"
    | "senior_shortfall"
    | "relaxed_timing"
    | "info";
  message: string;
  matchTeamId?: string;
  refereeTeamId?: string;
}

/** Referee load for one team across imported dates. */
export interface RefereeLoadRow {
  teamId: string;
  team: string;
  total: number;
  byDate: Record<string, number>;
}

export interface RefereeAssignmentResult {
  scheduled: ScheduledMatchWithReferee[];
  warnings: RefereeWarning[];
  loadSummary: RefereeLoadRow[];
}

/** Playing team on a date (for referee eligibility). */
export interface TeamOnDate {
  teamId: string;
  team: string;
  gender: "M" | "J";
  ageCategory: AgeCategory;
  startMin: number;
  endMin: number;
}
