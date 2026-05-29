/**
 * Referee assignment after match planning (does not change schedule).
 * Timing: ideal buffers preferred; minimum buffers allowed with warnings.
 * Load: per-date caps; cross-date totals used to balance picks.
 */

import type { AgeCategory, ScheduledMatch } from "@/lib/planner/types";
import type {
  RefereeAssignmentResult,
  RefereeLoadRow,
  RefereeWarning,
  ScheduledMatchWithReferee,
  TeamOnDate,
} from "./types";

const TVF_TEAM_IDS = new Set(["MO16-1", "MO18-1", "JO18-1"]);
const SENIOR_REF_TARGET = 3;
const AFTER_1300 = 13 * 60;
const IDEAL_BEFORE_OWN = 45;
const MIN_BEFORE_OWN = 20;
const IDEAL_AFTER_OWN = 30;
const MIN_AFTER_OWN = 20;
const MAX_PREFERRED = 2;
const MAX_ALLOWED = 3;

type TimingTier = "ideal" | "relaxed" | "blocked";
type TimingDirection = "before_own" | "after_own";

interface TimingCheck {
  tier: TimingTier;
  gapMinutes?: number;
  direction?: TimingDirection;
}

interface AssignmentCounts {
  onDate: Map<string, number>;
  total: Map<string, number>;
}

interface CandidateRejection {
  teamId: string;
  reason: string;
}

interface PartitionedCandidates {
  ideal: TeamOnDate[];
  relaxed: TeamOnDate[];
  rejected: CandidateRejection[];
}

interface RefereePick {
  team: TeamOnDate;
  relaxed: boolean;
  timing?: TimingCheck;
}

function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

function fromMinutes(min: number): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `${h.toString().padStart(2, "0")}:${m.toString().padStart(2, "0")}`;
}

function isYouthAge(age: AgeCategory): boolean {
  return ["O7", "O8", "O9", "O10"].includes(age);
}

function needsTeamReferee(match: ScheduledMatch): boolean {
  if (isYouthAge(match.ageCategory)) return false;
  if (TVF_TEAM_IDS.has(match.teamId)) return false;
  return true;
}

function isSeniorEligibleMatch(match: ScheduledMatch): boolean {
  if (TVF_TEAM_IDS.has(match.teamId)) return false;
  if (match.ageCategory !== "O16" && match.ageCategory !== "O18") return false;
  return toMinutes(match.startTime) >= AFTER_1300;
}

/** Hard: no overlap. Soft: ideal vs minimum gap before/after own match. */
function checkRefereeTiming(
  refTeam: TeamOnDate,
  target: ScheduledMatch
): TimingCheck {
  const targetStart = toMinutes(target.startTime);
  const targetEnd = toMinutes(target.endTime);

  const overlaps =
    targetStart < refTeam.endMin && targetEnd > refTeam.startMin;
  if (overlaps) return { tier: "blocked" };

  if (targetEnd <= refTeam.startMin) {
    const gap = refTeam.startMin - targetEnd;
    if (gap >= IDEAL_BEFORE_OWN) return { tier: "ideal" };
    if (gap >= MIN_BEFORE_OWN) {
      return {
        tier: "relaxed",
        gapMinutes: gap,
        direction: "before_own",
      };
    }
    return { tier: "blocked" };
  }

  if (targetStart >= refTeam.endMin) {
    const gap = targetStart - refTeam.endMin;
    if (gap >= IDEAL_AFTER_OWN) return { tier: "ideal" };
    if (gap >= MIN_AFTER_OWN) {
      return {
        tier: "relaxed",
        gapMinutes: gap,
        direction: "after_own",
      };
    }
    return { tier: "blocked" };
  }

  return { tier: "blocked" };
}

function relaxedTimingWarning(
  refereeTeamId: string,
  timing: TimingCheck
): string {
  const gap = timing.gapMinutes ?? 0;
  if (timing.direction === "before_own") {
    return `${refereeTeamId} assigned with relaxed timing: ${gap} min before own match (ideal ${IDEAL_BEFORE_OWN} min).`;
  }
  return `${refereeTeamId} assigned with relaxed timing: ${gap} min after own match (ideal ${IDEAL_AFTER_OWN} min).`;
}

function partitionRefereeCandidates(
  pool: TeamOnDate[],
  match: ScheduledMatch,
  counts: AssignmentCounts
): PartitionedCandidates {
  const ideal: TeamOnDate[] = [];
  const relaxed: TeamOnDate[] = [];
  const rejected: CandidateRejection[] = [];

  for (const t of pool) {
    if (t.teamId === match.teamId) {
      rejected.push({ teamId: t.teamId, reason: "same playing team" });
      continue;
    }
    const dayCount = counts.onDate.get(t.teamId) ?? 0;
    if (dayCount >= MAX_ALLOWED) {
      rejected.push({
        teamId: t.teamId,
        reason: `max assignments this date (${dayCount}/${MAX_ALLOWED})`,
      });
      continue;
    }
    const timing = checkRefereeTiming(t, match);
    if (timing.tier === "blocked") {
      rejected.push({
        teamId: t.teamId,
        reason: `timing not possible (own ${fromMinutes(t.startMin)}–${fromMinutes(t.endMin)})`,
      });
      continue;
    }
    if (timing.tier === "ideal") ideal.push(t);
    else relaxed.push(t);
  }

  return { ideal, relaxed, rejected };
}

function sortRefereeCandidates(
  candidates: TeamOnDate[],
  counts: AssignmentCounts,
  preferBoys: boolean
): TeamOnDate[] {
  return [...candidates].sort((a, b) => {
    const totalA = counts.total.get(a.teamId) ?? 0;
    const totalB = counts.total.get(b.teamId) ?? 0;
    if (totalA !== totalB) return totalA - totalB;

    const dayA = counts.onDate.get(a.teamId) ?? 0;
    const dayB = counts.onDate.get(b.teamId) ?? 0;
    if (dayA !== dayB) return dayA - dayB;

    if (preferBoys) {
      const aBoy = a.gender === "J" ? 0 : 1;
      const bBoy = b.gender === "J" ? 0 : 1;
      if (aBoy !== bBoy) return aBoy - bBoy;
    }
    return a.teamId.localeCompare(b.teamId);
  });
}

function pickRefereeFromEligible(
  ideal: TeamOnDate[],
  relaxed: TeamOnDate[],
  match: ScheduledMatch,
  counts: AssignmentCounts,
  preferBoys: boolean
): RefereePick | undefined {
  const idealSorted = sortRefereeCandidates(ideal, counts, preferBoys);
  const idealUnder = idealSorted.filter(
    (t) => (counts.onDate.get(t.teamId) ?? 0) < MAX_PREFERRED
  );
  const idealPick = idealUnder[0] ?? idealSorted[0];
  if (idealPick) {
    return { team: idealPick, relaxed: false, timing: { tier: "ideal" } };
  }

  const relaxedSorted = sortRefereeCandidates(relaxed, counts, preferBoys);
  const relaxedUnder = relaxedSorted.filter(
    (t) => (counts.onDate.get(t.teamId) ?? 0) < MAX_PREFERRED
  );
  const relaxedPick = relaxedUnder[0] ?? relaxedSorted[0];
  if (relaxedPick) {
    const timing = checkRefereeTiming(relaxedPick, match);
    return { team: relaxedPick, relaxed: true, timing };
  }

  return undefined;
}

function summarizeRejections(rejected: CandidateRejection[], limit = 6): string {
  if (rejected.length === 0) return "none";
  const parts = rejected
    .slice(0, limit)
    .map((r) => `${r.teamId} (${r.reason})`);
  const suffix =
    rejected.length > limit ? `; +${rejected.length - limit} more` : "";
  return parts.join("; ") + suffix;
}

function incrementAssignment(
  teamId: string,
  counts: AssignmentCounts
): number {
  const dayCount = (counts.onDate.get(teamId) ?? 0) + 1;
  counts.onDate.set(teamId, dayCount);
  counts.total.set(teamId, (counts.total.get(teamId) ?? 0) + 1);
  return dayCount;
}

function recordRefereeAssignment(
  row: ScheduledMatchWithReferee,
  pick: RefereePick,
  counts: AssignmentCounts,
  warnings: RefereeWarning[],
  options?: { fallbackUsed?: boolean }
): void {
  const dayCount = incrementAssignment(pick.team.teamId, counts);
  row.referee = pick.team.team;

  if (pick.relaxed && pick.timing?.tier === "relaxed") {
    warnings.push({
      type: "relaxed_timing",
      message: relaxedTimingWarning(pick.team.teamId, pick.timing),
      matchTeamId: row.teamId,
      refereeTeamId: pick.team.teamId,
    });
  }

  if (dayCount === 3) {
    warnings.push({
      type: "three_assignments",
      message: `${pick.team.teamId} assigned as referee 3 times on ${row.date}.`,
      refereeTeamId: pick.team.teamId,
    });
  }

  if (options?.fallbackUsed) {
    warnings.push({
      type: "fallback",
      message: `Fallback referee age used for ${row.team} (${row.teamId}): ${pick.team.teamId}.`,
      matchTeamId: row.teamId,
      refereeTeamId: pick.team.teamId,
    });
  }
}

function pickFromPartitioned(
  partitioned: PartitionedCandidates,
  match: ScheduledMatch,
  counts: AssignmentCounts,
  preferBoys: boolean
): RefereePick | undefined {
  return pickRefereeFromEligible(
    partitioned.ideal,
    partitioned.relaxed,
    match,
    counts,
    preferBoys
  );
}

function assignO12MatchReferee(
  row: ScheduledMatchWithReferee,
  teamsOnDate: TeamOnDate[],
  counts: AssignmentCounts,
  warnings: RefereeWarning[]
): void {
  const matchIsBoys = row.teamId.startsWith("J");
  const primaryPool = teamsOnDate.filter((t) => t.ageCategory === "O16");
  const fallbackPool = teamsOnDate.filter((t) => t.ageCategory === "O18");

  const primary = partitionRefereeCandidates(primaryPool, row, counts);
  const fallback = partitionRefereeCandidates(fallbackPool, row, counts);

  const primaryPick = pickFromPartitioned(primary, row, counts, matchIsBoys);
  if (primaryPick) {
    recordRefereeAssignment(row, primaryPick, counts, warnings);
    return;
  }

  const fallbackPick = pickFromPartitioned(fallback, row, counts, matchIsBoys);
  if (fallbackPick) {
    recordRefereeAssignment(row, fallbackPick, counts, warnings, {
      fallbackUsed: true,
    });
    return;
  }

  row.referee = "TVF";
  warnings.push({
    type: "no_referee",
    message:
      `O12 fallback to TVF: no valid O16/O18 referee team found for ${row.team} (${row.teamId}) at ${row.startTime}. ` +
      `O16 on date: ${primaryPool.length} (ideal ${primary.ideal.length}, relaxed ${primary.relaxed.length}). ` +
      `O18 on date: ${fallbackPool.length} (ideal ${fallback.ideal.length}, relaxed ${fallback.relaxed.length}). ` +
      `O16 rejections: ${summarizeRejections(primary.rejected)}. ` +
      `O18 rejections: ${summarizeRejections(fallback.rejected)}.`,
    matchTeamId: row.teamId,
  });
}

function candidatePoolsForMatch(
  match: ScheduledMatch,
  teamsOnDate: TeamOnDate[]
): { primary: TeamOnDate[]; fallback: TeamOnDate[] } {
  const age = match.ageCategory;
  if (match.teamId === "MO14-1") {
    return {
      primary: teamsOnDate.filter(
        (t) => t.teamId === "MO18-1" || t.teamId === "MO18-2"
      ),
      fallback: [],
    };
  }
  if (age === "O11") {
    return {
      primary: teamsOnDate.filter((t) => t.ageCategory === "O16"),
      fallback: [],
    };
  }
  if (age === "O14") {
    return {
      primary: teamsOnDate.filter((t) => t.ageCategory === "O18"),
      fallback: teamsOnDate.filter((t) => t.ageCategory === "O16"),
    };
  }
  return {
    primary: teamsOnDate.filter(
      (t) => t.ageCategory === "O16" || t.ageCategory === "O18"
    ),
    fallback: [],
  };
}

function candidateRefereesForMatch(
  match: ScheduledMatch,
  teamsOnDate: TeamOnDate[],
  counts: AssignmentCounts
): {
  ideal: TeamOnDate[];
  relaxed: TeamOnDate[];
  fallbackUsed: boolean;
} {
  const matchIsBoys = match.teamId.startsWith("J");
  const { primary, fallback } = candidatePoolsForMatch(match, teamsOnDate);

  const primaryPart = partitionRefereeCandidates(primary, match, counts);
  const hasPrimary =
    primaryPart.ideal.length > 0 || primaryPart.relaxed.length > 0;

  if (hasPrimary) {
    return {
      ideal: sortRefereeCandidates(primaryPart.ideal, counts, matchIsBoys),
      relaxed: sortRefereeCandidates(primaryPart.relaxed, counts, matchIsBoys),
      fallbackUsed: false,
    };
  }

  const fallbackPart = partitionRefereeCandidates(fallback, match, counts);
  return {
    ideal: sortRefereeCandidates(fallbackPart.ideal, counts, matchIsBoys),
    relaxed: sortRefereeCandidates(fallbackPart.relaxed, counts, matchIsBoys),
    fallbackUsed: fallback.length > 0,
  };
}

function countTeamRefereeCandidates(
  match: ScheduledMatch,
  teamsOnDate: TeamOnDate[],
  counts: AssignmentCounts
): number {
  const { ideal, relaxed } = candidateRefereesForMatch(
    match,
    teamsOnDate,
    counts
  );
  return ideal.length + relaxed.length;
}

function matchesDateLabel(matches: ScheduledMatch[]): string {
  return matches[0]?.date ?? "date";
}

function assignSeniorRefereeSlots(
  result: ScheduledMatchWithReferee[],
  teamsOnDate: TeamOnDate[],
  counts: AssignmentCounts,
  warnings: RefereeWarning[]
): void {
  const eligible = result.filter(
    (m) => needsTeamReferee(m) && isSeniorEligibleMatch(m) && !m.referee
  );

  eligible.sort((a, b) => {
    const countA = countTeamRefereeCandidates(a, teamsOnDate, counts);
    const countB = countTeamRefereeCandidates(b, teamsOnDate, counts);
    if (countA !== countB) return countA - countB;
    return (
      toMinutes(a.startTime) - toMinutes(b.startTime) ||
      a.teamId.localeCompare(b.teamId)
    );
  });

  const senTargets = eligible.slice(0, SENIOR_REF_TARGET);
  for (const target of senTargets) {
    target.referee = "Sen";
  }

  let internalRefsAssigned = 0;
  for (const target of senTargets) {
    const pool = teamsOnDate.filter(
      (t) =>
        (t.ageCategory === "O16" || t.ageCategory === "O18") &&
        t.teamId !== target.teamId
    );
    const partitioned = partitionRefereeCandidates(pool, target, counts);
    const pick = pickFromPartitioned(partitioned, target, counts, false);
    if (pick) {
      const dayCount = incrementAssignment(pick.team.teamId, counts);
      internalRefsAssigned++;
      if (pick.relaxed && pick.timing?.tier === "relaxed") {
        warnings.push({
          type: "relaxed_timing",
          message: relaxedTimingWarning(pick.team.teamId, pick.timing),
          matchTeamId: target.teamId,
          refereeTeamId: pick.team.teamId,
        });
      }
      if (dayCount === 3) {
        warnings.push({
          type: "three_assignments",
          message: `${pick.team.teamId} assigned as referee 3 times on ${target.date} (Sen slot for ${target.teamId}).`,
          refereeTeamId: pick.team.teamId,
        });
      }
    }
  }

  const date = matchesDateLabel(result);
  if (eligible.length > 0 && senTargets.length < SENIOR_REF_TARGET) {
    warnings.push({
      type: "senior_shortfall",
      message: `Only ${senTargets.length} of ${SENIOR_REF_TARGET} senior (Sen) slots on ${date} (${eligible.length} eligible match${eligible.length === 1 ? "" : "es"}).`,
    });
  }
  if (senTargets.length > 0 && internalRefsAssigned < senTargets.length) {
    warnings.push({
      type: "senior_shortfall",
      message: `${senTargets.length - internalRefsAssigned} Sen match(es) on ${date} could not be paired with an internal O16/O18 referee team (display remains Sen).`,
    });
  }
}

function buildTeamsOnDate(matches: ScheduledMatch[]): TeamOnDate[] {
  return matches.map((m) => ({
    teamId: m.teamId,
    team: m.team,
    gender: m.teamId.startsWith("J") ? "J" : "M",
    ageCategory: m.ageCategory,
    startMin: toMinutes(m.startTime),
    endMin: toMinutes(m.endTime),
  }));
}

function assignRefereesForDate(
  matches: ScheduledMatch[],
  counts: AssignmentCounts,
  teamNames: Map<string, string>,
  warnings: RefereeWarning[]
): ScheduledMatchWithReferee[] {
  const teamsOnDate = buildTeamsOnDate(matches);
  for (const t of teamsOnDate) {
    if (!teamNames.has(t.teamId)) teamNames.set(t.teamId, t.team);
  }

  const result: ScheduledMatchWithReferee[] = matches.map((m) => ({
    ...m,
    referee: "",
  }));

  for (const row of result) {
    if (isYouthAge(row.ageCategory)) {
      row.referee = "Ouders";
    } else if (TVF_TEAM_IDS.has(row.teamId)) {
      row.referee = "TVF";
    }
  }

  const o12Matches = result.filter(
    (m) => m.ageCategory === "O12" && needsTeamReferee(m) && !m.referee
  );
  o12Matches.sort(
    (a, b) => toMinutes(a.startTime) - toMinutes(b.startTime)
  );
  for (const row of o12Matches) {
    assignO12MatchReferee(row, teamsOnDate, counts, warnings);
  }

  assignSeniorRefereeSlots(result, teamsOnDate, counts, warnings);

  for (const row of result) {
    if (row.referee) continue;
    if (!needsTeamReferee(row)) continue;
    if (row.ageCategory === "O12") continue;

    const { ideal, relaxed, fallbackUsed } = candidateRefereesForMatch(
      row,
      teamsOnDate,
      counts
    );
    const pick = pickRefereeFromEligible(
      ideal,
      relaxed,
      row,
      counts,
      row.teamId.startsWith("J")
    );

    if (pick) {
      recordRefereeAssignment(row, pick, counts, warnings, { fallbackUsed });
    } else if (row.teamId === "MO14-1") {
      row.referee = "TVF";
      warnings.push({
        type: "no_referee",
        message: `MO14-1: neither MO18-1 nor MO18-2 available; assigned TVF.`,
        matchTeamId: row.teamId,
      });
    } else {
      row.referee = "TVF";
      warnings.push({
        type: "no_referee",
        message: `No valid team referee for ${row.team} (${row.teamId}); assigned TVF.`,
        matchTeamId: row.teamId,
      });
    }
  }

  for (const [teamId, count] of counts.onDate) {
    if (count > MAX_ALLOWED) {
      warnings.push({
        type: "three_assignments",
        message: `${teamId} has ${count} referee assignments on ${matches[0]?.date ?? "date"} (max ${MAX_ALLOWED}).`,
        refereeTeamId: teamId,
      });
    }
  }

  return result;
}

function buildLoadSummary(
  countsByDate: Map<string, Map<string, number>>,
  teamNames: Map<string, string>
): RefereeLoadRow[] {
  const totals = new Map<string, number>();
  for (const dayMap of countsByDate.values()) {
    for (const [teamId, count] of dayMap) {
      totals.set(teamId, (totals.get(teamId) ?? 0) + count);
    }
  }

  const dates = [...countsByDate.keys()].sort();
  const rows: RefereeLoadRow[] = [];

  for (const teamId of [...totals.keys()].sort()) {
    const byDate: Record<string, number> = {};
    for (const date of dates) {
      const n = countsByDate.get(date)?.get(teamId) ?? 0;
      if (n > 0) byDate[date] = n;
    }
    rows.push({
      teamId,
      team: teamNames.get(teamId) ?? teamId,
      total: totals.get(teamId) ?? 0,
      byDate,
    });
  }

  rows.sort((a, b) => b.total - a.total || a.teamId.localeCompare(b.teamId));
  return rows;
}

/**
 * Assign referees to an existing schedule. Processes each date separately;
 * balances picks using total assignment counts across all dates in the schedule.
 */
export function assignReferees(
  schedule: ScheduledMatch[]
): RefereeAssignmentResult {
  const warnings: RefereeWarning[] = [];
  const byDate = new Map<string, ScheduledMatch[]>();
  const teamNames = new Map<string, string>();
  const countsByDate = new Map<string, Map<string, number>>();
  const totalCounts = new Map<string, number>();

  for (const m of schedule) {
    const list = byDate.get(m.date) ?? [];
    list.push(m);
    byDate.set(m.date, list);
    teamNames.set(m.teamId, m.team);
  }

  const scheduled: ScheduledMatchWithReferee[] = [];
  const dates = [...byDate.keys()].sort();

  for (const date of dates) {
    const dayMatches = byDate.get(date)!;
    dayMatches.sort(
      (a, b) =>
        toMinutes(a.startTime) - toMinutes(b.startTime) ||
        a.laneCode.localeCompare(b.laneCode)
    );
    const onDate = new Map<string, number>();
    countsByDate.set(date, onDate);
    const counts: AssignmentCounts = { onDate, total: totalCounts };
    scheduled.push(
      ...assignRefereesForDate(dayMatches, counts, teamNames, warnings)
    );
  }

  scheduled.sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      toMinutes(a.startTime) - toMinutes(b.startTime) ||
      a.laneCode.localeCompare(b.laneCode)
  );

  const loadSummary = buildLoadSummary(countsByDate, teamNames);

  return { scheduled, warnings, loadSummary };
}
