/**
 * Referee assignment after match planning (does not change schedule).
 *
 * TODO: Season-wide referee balance across multiple dates (future view).
 */

import type { AgeCategory, ScheduledMatch } from "@/lib/planner/types";
import type {
  RefereeAssignmentResult,
  RefereeWarning,
  ScheduledMatchWithReferee,
  TeamOnDate,
} from "./types";

const TVF_TEAM_IDS = new Set(["MO16-1", "MO18-1", "JO18-1"]);
const SENIOR_REF_TARGET = 3;
const AFTER_1300 = 13 * 60;
const GAP_BEFORE_OWN = 45;
const GAP_AFTER_OWN = 30;
const MAX_PREFERRED = 2;
const MAX_ALLOWED = 3;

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

function timingAllowsReferee(
  refTeam: TeamOnDate,
  target: ScheduledMatch
): boolean {
  const targetStart = toMinutes(target.startTime);
  const targetEnd = toMinutes(target.endTime);
  if (targetStart >= refTeam.endMin + GAP_AFTER_OWN) return true;
  if (targetEnd + GAP_BEFORE_OWN <= refTeam.startMin) return true;
  return false;
}

interface CandidateRejection {
  teamId: string;
  reason: string;
}

interface PartitionedCandidates {
  eligible: TeamOnDate[];
  rejected: CandidateRejection[];
}

function partitionRefereeCandidates(
  pool: TeamOnDate[],
  match: ScheduledMatch,
  assignmentCount: Map<string, number>
): PartitionedCandidates {
  const eligible: TeamOnDate[] = [];
  const rejected: CandidateRejection[] = [];

  for (const t of pool) {
    if (t.teamId === match.teamId) {
      rejected.push({ teamId: t.teamId, reason: "same playing team" });
      continue;
    }
    const count = assignmentCount.get(t.teamId) ?? 0;
    if (count >= MAX_ALLOWED) {
      rejected.push({
        teamId: t.teamId,
        reason: `max assignments (${count}/${MAX_ALLOWED})`,
      });
      continue;
    }
    if (!timingAllowsReferee(t, match)) {
      rejected.push({
        teamId: t.teamId,
        reason: `timing conflict (own ${fromMinutes(t.startMin)}–${fromMinutes(t.endMin)})`,
      });
      continue;
    }
    eligible.push(t);
  }

  return { eligible, rejected };
}

function sortRefereeCandidates(
  candidates: TeamOnDate[],
  assignmentCount: Map<string, number>,
  preferBoys: boolean
): TeamOnDate[] {
  return [...candidates].sort((a, b) => {
    const countA = assignmentCount.get(a.teamId) ?? 0;
    const countB = assignmentCount.get(b.teamId) ?? 0;
    if (countA !== countB) return countA - countB;
    if (preferBoys) {
      const aBoy = a.gender === "J" ? 0 : 1;
      const bBoy = b.gender === "J" ? 0 : 1;
      if (aBoy !== bBoy) return aBoy - bBoy;
    }
    return a.teamId.localeCompare(b.teamId);
  });
}

/** Prefer &lt;2 assignments; allow 2 only when no team with 0–1 exists; never exceed MAX_ALLOWED. */
function pickRefereeFromEligible(
  eligible: TeamOnDate[],
  assignmentCount: Map<string, number>,
  preferBoys: boolean
): TeamOnDate | undefined {
  if (eligible.length === 0) return undefined;
  const sorted = sortRefereeCandidates(eligible, assignmentCount, preferBoys);
  const underPreferred = sorted.filter(
    (t) => (assignmentCount.get(t.teamId) ?? 0) < MAX_PREFERRED
  );
  return underPreferred[0] ?? sorted[0];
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

function recordRefereeAssignment(
  row: ScheduledMatchWithReferee,
  pick: TeamOnDate,
  assignmentCount: Map<string, number>,
  warnings: RefereeWarning[],
  options?: { fallbackUsed?: boolean }
): void {
  const count = (assignmentCount.get(pick.teamId) ?? 0) + 1;
  assignmentCount.set(pick.teamId, count);
  row.referee = pick.team;

  if (count === 3) {
    warnings.push({
      type: "three_assignments",
      message: `${pick.teamId} assigned as referee 3 times on ${row.date}.`,
      refereeTeamId: pick.teamId,
    });
  }

  if (options?.fallbackUsed) {
    warnings.push({
      type: "fallback",
      message: `Fallback referee age used for ${row.team} (${row.teamId}): ${pick.teamId}.`,
      matchTeamId: row.teamId,
      refereeTeamId: pick.teamId,
    });
  }
}

function assignO12MatchReferee(
  row: ScheduledMatchWithReferee,
  teamsOnDate: TeamOnDate[],
  assignmentCount: Map<string, number>,
  warnings: RefereeWarning[]
): void {
  const matchIsBoys = row.teamId.startsWith("J");
  const primaryPool = teamsOnDate.filter((t) => t.ageCategory === "O16");
  const fallbackPool = teamsOnDate.filter((t) => t.ageCategory === "O18");

  const primary = partitionRefereeCandidates(
    primaryPool,
    row,
    assignmentCount
  );
  const fallback = partitionRefereeCandidates(
    fallbackPool,
    row,
    assignmentCount
  );

  const primaryPick = pickRefereeFromEligible(
    primary.eligible,
    assignmentCount,
    matchIsBoys
  );
  if (primaryPick) {
    recordRefereeAssignment(row, primaryPick, assignmentCount, warnings);
    return;
  }

  const fallbackPick = pickRefereeFromEligible(
    fallback.eligible,
    assignmentCount,
    matchIsBoys
  );
  if (fallbackPick) {
    recordRefereeAssignment(row, fallbackPick, assignmentCount, warnings, {
      fallbackUsed: true,
    });
    return;
  }

  row.referee = "TVF";
  warnings.push({
    type: "no_referee",
    message:
      `O12 fallback to TVF: no valid O16/O18 referee team found for ${row.team} (${row.teamId}) at ${row.startTime}. ` +
      `O16 candidates on date: ${primaryPool.length} (${primary.eligible.length} eligible). ` +
      `O18 candidates on date: ${fallbackPool.length} (${fallback.eligible.length} eligible). ` +
      `O16 rejections: ${summarizeRejections(primary.rejected)}. ` +
      `O18 rejections: ${summarizeRejections(fallback.rejected)}.`,
    matchTeamId: row.teamId,
  });
}

function candidateRefereesForMatch(
  match: ScheduledMatch,
  teamsOnDate: TeamOnDate[],
  assignmentCount: Map<string, number>
): { candidates: TeamOnDate[]; fallbackUsed: boolean } {
  const age = match.ageCategory;
  const matchIsBoys = match.teamId.startsWith("J");
  let primary: TeamOnDate[] = [];
  let fallback: TeamOnDate[] = [];

  if (match.teamId === "MO14-1") {
    primary = teamsOnDate.filter(
      (t) => t.teamId === "MO18-1" || t.teamId === "MO18-2"
    );
  } else if (age === "O11") {
    primary = teamsOnDate.filter((t) => t.ageCategory === "O16");
  } else if (age === "O14") {
    primary = teamsOnDate.filter((t) => t.ageCategory === "O18");
    fallback = teamsOnDate.filter((t) => t.ageCategory === "O16");
  } else {
    primary = teamsOnDate.filter(
      (t) => t.ageCategory === "O16" || t.ageCategory === "O18"
    );
  }

  const primaryEligible = sortRefereeCandidates(
    partitionRefereeCandidates(primary, match, assignmentCount).eligible,
    assignmentCount,
    matchIsBoys
  );
  const fallbackEligible = sortRefereeCandidates(
    partitionRefereeCandidates(fallback, match, assignmentCount).eligible,
    assignmentCount,
    matchIsBoys
  );

  if (primaryEligible.length > 0) {
    return { candidates: primaryEligible, fallbackUsed: false };
  }
  return {
    candidates: fallbackEligible,
    fallbackUsed: fallback.length > 0 && fallbackEligible.length > 0,
  };
}

function countTeamRefereeCandidates(
  match: ScheduledMatch,
  teamsOnDate: TeamOnDate[],
  assignmentCount: Map<string, number>
): number {
  return candidateRefereesForMatch(match, teamsOnDate, assignmentCount)
    .candidates.length;
}

function matchesDateLabel(matches: ScheduledMatch[]): string {
  return matches[0]?.date ?? "date";
}

/** Label up to 3 eligible O16/O18 (≥13:00) matches as Sen before normal team referees. */
function assignSeniorRefereeSlots(
  result: ScheduledMatchWithReferee[],
  teamsOnDate: TeamOnDate[],
  assignmentCount: Map<string, number>,
  warnings: RefereeWarning[]
): void {
  const eligible = result.filter(
    (m) => needsTeamReferee(m) && isSeniorEligibleMatch(m) && !m.referee
  );

  eligible.sort((a, b) => {
    const countA = countTeamRefereeCandidates(a, teamsOnDate, assignmentCount);
    const countB = countTeamRefereeCandidates(b, teamsOnDate, assignmentCount);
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
    const seniors = teamsOnDate.filter(
      (t) =>
        (t.ageCategory === "O16" || t.ageCategory === "O18") &&
        t.teamId !== target.teamId &&
        (assignmentCount.get(t.teamId) ?? 0) < MAX_ALLOWED &&
        timingAllowsReferee(t, target)
    );
    const ref = pickRefereeFromEligible(seniors, assignmentCount, false);
    if (ref) {
      const count = (assignmentCount.get(ref.teamId) ?? 0) + 1;
      assignmentCount.set(ref.teamId, count);
      internalRefsAssigned++;
      if (count === 3) {
        warnings.push({
          type: "three_assignments",
          message: `${ref.teamId} assigned as referee 3 times on ${target.date} (Sen slot for ${target.teamId}).`,
          refereeTeamId: ref.teamId,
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
  warnings: RefereeWarning[]
): ScheduledMatchWithReferee[] {
  const teamsOnDate = buildTeamsOnDate(matches);
  const assignmentCount = new Map<string, number>();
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
    assignO12MatchReferee(row, teamsOnDate, assignmentCount, warnings);
  }

  assignSeniorRefereeSlots(result, teamsOnDate, assignmentCount, warnings);

  for (const row of result) {
    if (row.referee) continue;
    if (!needsTeamReferee(row)) continue;
    if (row.ageCategory === "O12") continue;

    const { candidates, fallbackUsed } = candidateRefereesForMatch(
      row,
      teamsOnDate,
      assignmentCount
    );
    const pick = pickRefereeFromEligible(
      candidates,
      assignmentCount,
      row.teamId.startsWith("J")
    );

    if (pick) {
      recordRefereeAssignment(row, pick, assignmentCount, warnings, {
        fallbackUsed,
      });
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

  for (const [teamId, count] of assignmentCount) {
    if (count > MAX_ALLOWED) {
      warnings.push({
        type: "three_assignments",
        message: `${teamId} has ${count} referee assignments (max ${MAX_ALLOWED}).`,
        refereeTeamId: teamId,
      });
    }
  }

  return result;
}

/**
 * Assign referees to an existing schedule (per date). Does not modify match times or lanes.
 */
export function assignReferees(
  schedule: ScheduledMatch[]
): RefereeAssignmentResult {
  const warnings: RefereeWarning[] = [];
  const byDate = new Map<string, ScheduledMatch[]>();

  for (const m of schedule) {
    const list = byDate.get(m.date) ?? [];
    list.push(m);
    byDate.set(m.date, list);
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
    scheduled.push(...assignRefereesForDate(dayMatches, warnings));
  }

  scheduled.sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      toMinutes(a.startTime) - toMinutes(b.startTime) ||
      a.laneCode.localeCompare(b.laneCode)
  );

  return { scheduled, warnings };
}
