/**
 * Match planner types (MVP1 – no referee assignment).
 */

/** One row from CSV: date, team (one home match per row). */
export interface CsvRow {
  date: string;
  team: string;
}

/** Parsed team identity: MO/JO + age category. */
export type AgeCategory =
  | "O7"
  | "O8"
  | "O9"
  | "O10"
  | "O11"
  | "O12"
  | "O14"
  | "O16"
  | "O18";

export interface TeamInfo {
  /** Original team name from CSV. */
  rawName: string;
  /** Normalized id e.g. "MO14-5", "JO10-Wit". */
  teamId: string;
  /** M = Meisjes, J = Jongens. */
  gender: "M" | "J";
  ageCategory: AgeCategory;
}

/** Match to schedule (from CSV row + parsed team). */
export interface MatchInput {
  date: string;
  team: string;
  teamInfo: TeamInfo;
}

/**
 * Lane codes: real occupancy (1 = full field; 2A/2B/… = 1 lane; 2AB/2CD = 2 lanes; 2ABC/2BCD = 3 lanes).
 */
export type LaneCode =
  | "1"
  | "2A"
  | "2B"
  | "2C"
  | "2D"
  | "2AB"
  | "2CD"
  | "2ABC"
  | "2BCD"
  | "2ABCD"
  | "3A"
  | "3B"
  | "3C"
  | "3D"
  | "3AB"
  | "3CD"
  | "3ABC"
  | "3BCD"
  | "3ABCD";

/** One scheduled slot: start on 10-min grid, endTime = start + duration. */
export interface ScheduledMatch {
  /** Match date (from selected date or CSV row). */
  date: string;
  /** HH:MM (10-min grid). */
  startTime: string;
  /** HH:MM (start + duration; gap not included). */
  endTime: string;
  team: string;
  teamId: string;
  ageCategory: AgeCategory;
  laneCode: LaneCode;
}

export interface PlannerWarning {
  type: "soft" | "early_start" | "info";
  message: string;
  teamId?: string;
}

export interface PlannerError {
  team: string;
  teamId?: string;
  message: string;
  constraint?: string;
}

export interface PlanResult {
  success: boolean;
  scheduled: ScheduledMatch[];
  warnings: PlannerWarning[];
  errors: PlannerError[];
}
