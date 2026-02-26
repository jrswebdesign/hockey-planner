/**
 * Match planner: deterministic placement with lane-set occupancy.
 * Time grid: 5 min. Match block = play + 5 min halftime (65/95 min). Changeover = 10 min after endTime.
 * Veld 1: changeover blocks whole field. Veld 2/3: changeover blocks only used lanes.
 */

import type {
  AgeCategory,
  LaneCode,
  MatchInput,
  PlanResult,
  PlannerError,
  PlannerWarning,
  ScheduledMatch,
  TeamInfo,
} from "./types";

const AGE_CATEGORIES: AgeCategory[] = [
  "O7", "O8", "O9", "O10", "O11", "O12", "O14", "O16", "O18",
];

/** Atomic lanes used for occupancy (one code can block multiple). */
type InternalLane = "1" | "2A" | "2B" | "2C" | "2D" | "3A" | "3B" | "3C" | "3D";

/** Lane-set size by age: O7–O9 = 1, O10 = 2, O11 = 3, O12+ = full (1). */
function laneSetSize(age: AgeCategory): number {
  if (["O12", "O14", "O16", "O18"].includes(age)) return 1;
  if (age === "O11") return 3;
  if (age === "O10") return 2;
  return 1;
}

/** Is this lane code on Veld 2? (for endTime conflict and O11 concurrency) */
function isOnVeld2(laneCode: LaneCode): boolean {
  return laneCode.startsWith("2");
}
/** Is this lane code on Veld 3? */
function isOnVeld3(laneCode: LaneCode): boolean {
  return laneCode.startsWith("3");
}

/** All atomic lanes on the same field (for Veld 1: whole field; Veld 2/3: used only for full-field codes here). */
function getFieldLanes(laneCode: LaneCode): InternalLane[] {
  if (laneCode === "1") return ["1"];
  if (laneCode.startsWith("2")) return ["2A", "2B", "2C", "2D"];
  return ["3A", "3B", "3C", "3D"];
}

/**
 * Lanes actually used by this match (for pause/occupancy).
 * Veld 1: whole field ["1"]. Veld 2/3: only the lanes in the lane-set (e.g. 2AB → 2A,2B).
 */
function getUsedLanes(laneCode: LaneCode): InternalLane[] {
  switch (laneCode) {
    case "1": return ["1"];
    case "2A": return ["2A"]; case "2B": return ["2B"]; case "2C": return ["2C"]; case "2D": return ["2D"];
    case "2AB": return ["2A", "2B"]; case "2CD": return ["2C", "2D"];
    case "2ABC": return ["2A", "2B", "2C"]; case "2BCD": return ["2B", "2C", "2D"];
    case "2ABCD": return ["2A", "2B", "2C", "2D"];
    case "3A": return ["3A"]; case "3B": return ["3B"]; case "3C": return ["3C"]; case "3D": return ["3D"];
    case "3AB": return ["3A", "3B"]; case "3CD": return ["3C", "3D"];
    case "3ABC": return ["3A", "3B", "3C"]; case "3BCD": return ["3B", "3C", "3D"];
    case "3ABCD": return ["3A", "3B", "3C", "3D"];
    default: return [];
  }
}

/** Minutes from midnight for HH:MM. */
function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

function fromMinutes(min: number): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `${h.toString().padStart(2, "0")}:${m.toString().padStart(2, "0")}`;
}

/** All 5-min grid slots in [startMin, endMin]. */
const GRID_MIN = 5;
function gridSlots(startMin: number, endMin: number): number[] {
  const out: number[] = [];
  for (let t = startMin; t <= endMin; t += GRID_MIN) out.push(t);
  return out;
}

/** Changeover buffer after match before next can start: 10 minutes. Veld 1: whole field; Veld 2/3: only used lanes. */
const CHANGEOVER_MIN = 10;
const FALLBACK_EARLIEST = toMinutes("08:30");

/** Parse "Meisjes O14-5" => MO14-5, "Jongens O10-Wit" => JO10-Wit. */
export function parseTeamName(team: string): TeamInfo {
  const raw = team.trim();
  const meisjes = /Meisjes\s+O(\d+)(?:[-](\S+))?/i.exec(raw);
  const jongens = /Jongens\s+O(\d+)(?:[-](\S+))?/i.exec(raw);
  const ageNum = meisjes?.[1] ?? jongens?.[1];
  const suffix = meisjes?.[2] ?? jongens?.[2];
  const age = ageNum ? parseInt(ageNum, 10) : NaN;
  const ageCategory = AGE_CATEGORIES.includes(`O${age}` as AgeCategory)
    ? (`O${age}` as AgeCategory)
    : "O10"; // fallback
  const gender = meisjes ? "M" : "J";
  const teamId = suffix ? `${gender}O${age}-${suffix}` : `${gender}O${age}`;
  return {
    rawName: raw,
    teamId,
    gender,
    ageCategory,
  };
}

/** Parse CSV with headers date, team. */
export function parseCsv(content: string): { rows: { date: string; team: string }[]; errors: string[] } {
  const lines = content.trim().split(/\r?\n/).filter(Boolean);
  const errors: string[] = [];
  if (lines.length === 0) {
    return { rows: [], errors: ["CSV is empty."] };
  }
  const header = lines[0].toLowerCase();
  const dateIdx = header.includes("date") ? header.split(",").map((h) => h.trim().toLowerCase()).indexOf("date") : 0;
  const teamIdx = header.includes("team") ? header.split(",").map((h) => h.trim().toLowerCase()).indexOf("team") : 1;
  const rows: { date: string; team: string }[] = [];
  for (let i = 1; i < lines.length; i++) {
    const parts = lines[i].split(",").map((p) => p.trim());
    const date = (parts[dateIdx] ?? "").trim();
    const team = (parts[teamIdx] ?? "").trim();
    if (!date || !team) {
      errors.push(`Row ${i + 1}: missing date or team.`);
      continue;
    }
    rows.push({ date, team });
  }
  return { rows, errors };
}

/** Match block (play + 5 min halftime) in minutes. endTime = start + this; occupiedUntil = endTime + 10. */
function durationMinutes(age: AgeCategory): number {
  if (["O7", "O8", "O9", "O10"].includes(age)) return 65;
  return 95;
}

/** Veld 1: 10:20–20:00. */
const VELD1_START = toMinutes("10:20");
const VELD1_END = toMinutes("20:00");

/** Veld 2 & 3: 08:30–20:00. */
const VELD2_3_START = toMinutes("08:30");
const VELD2_3_END = toMinutes("20:00");

const PREFERRED_EARLIEST = toMinutes("08:45");

/** O12/O14/O16/O18 only. O7–O11 NOT allowed on Veld 1. */
function canUseVeld1(age: AgeCategory): boolean {
  return ["O12", "O14", "O16", "O18"].includes(age);
}

/** O7/O8/O9/O10/O11. O12+ NOT allowed on Veld 2. */
function canUseVeld2(age: AgeCategory): boolean {
  return ["O7", "O8", "O9", "O10", "O11"].includes(age);
}

/** O7/O8/O9/O10/O11 only. O12/O14/O16/O18 NOT allowed on Veld 3. */
function canUseVeld3(age: AgeCategory): boolean {
  return ["O7", "O8", "O9", "O10", "O11"].includes(age);
}

/** Hard: MO16-1 start 12:00–12:30, Veld 1 only. */
function isMO16_1(teamId: string): boolean {
  return teamId === "MO16-1";
}

/** Hard: MO14-1, MO18-1 start 10:20–16:00, Veld 1 only. */
function isMO14_1_or_MO18_1(teamId: string): boolean {
  return teamId === "MO14-1" || teamId === "MO18-1";
}

function forcedVeld1Slots(teamId: string): { startMin: number; endMin: number }[] {
  if (teamId === "MO16-1") {
    const start = toMinutes("12:00");
    const end = toMinutes("12:30");
    return gridSlots(start, end).map((s) => ({ startMin: s, endMin: s + 95 }));
  }
  if (teamId === "MO14-1" || teamId === "MO18-1") {
    const start = VELD1_START;
    const end = toMinutes("16:00");
    return gridSlots(start, end).map((s) => ({ startMin: s, endMin: s + 95 }));
  }
  return [];
}

/** Occupancy: per atomic lane, release time (start + duration + gap). */
type LaneOccupancy = Map<InternalLane, number>;

/**
 * Compute occupancy from scheduled list.
 * Veld 1: whole field blocked until endTime + CHANGEOVER_MIN.
 * Veld 2/3: only the lanes used by each match are blocked until endTime + CHANGEOVER_MIN.
 */
function occupancyFromScheduled(
  placed: ScheduledMatch[],
  exclude?: ScheduledMatch
): LaneOccupancy {
  const occ = new Map<InternalLane, number>();
  for (const p of placed) {
    if (p === exclude) continue;
    const occupiedUntil = toMinutes(p.endTime) + CHANGEOVER_MIN;
    const usedLanes = getUsedLanes(p.laneCode);
    for (const lane of usedLanes) {
      const current = occ.get(lane) ?? 0;
      if (occupiedUntil > current) occ.set(lane, occupiedUntil);
    }
  }
  return occ;
}

/** Veld1 and Veld2 cannot share the same endTime. */
function veld1Veld2EndTimes(placed: ScheduledMatch[]): Set<number> {
  const veld1End = new Set<number>();
  const veld2End = new Set<number>();
  for (const p of placed) {
    const endMin = toMinutes(p.endTime);
    if (p.laneCode === "1") veld1End.add(endMin);
    if (isOnVeld2(p.laneCode)) veld2End.add(endMin);
  }
  const conflict = new Set<number>();
  veld1End.forEach((e) => {
    if (veld2End.has(e)) conflict.add(e);
  });
  return conflict;
}

function tryPlace(
  match: MatchInput,
  laneCode: LaneCode,
  startMin: number,
  occupancy: LaneOccupancy,
  placed: ScheduledMatch[],
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- signature for API
  _date: string
): { ok: boolean; endTimeMin?: number; failReason?: string } {
  const age = match.teamInfo.ageCategory;
  const dur = durationMinutes(age);
  const endTimeMin = startMin + dur;
  const occupiedUntil = endTimeMin + CHANGEOVER_MIN;
  const usedLanes = laneCode === "1" ? getFieldLanes(laneCode) : getUsedLanes(laneCode);

  if (laneCode === "1") {
    if (!canUseVeld1(age)) return { ok: false, failReason: "Veld 1 not allowed for this age" };
    if (startMin < VELD1_START || endTimeMin > VELD1_END) return { ok: false, failReason: "Outside Veld 1 window (10:20–20:00)" };
    const conflictEnd = veld1Veld2EndTimes(placed);
    if (conflictEnd.has(endTimeMin)) return { ok: false, failReason: "Veld 1 and Veld 2 same endTime" };
  } else if (isOnVeld2(laneCode)) {
    if (startMin < VELD2_3_START || endTimeMin > VELD2_3_END) return { ok: false, failReason: "Outside Veld 2 window (08:30–20:00)" };
    const allowedVeld2 = canUseVeld2(age) || (laneCode === "2ABCD" && canUseVeld1(age));
    if (!allowedVeld2) return { ok: false, failReason: "Veld 2 not allowed for this age" };
    const conflictEnd = veld1Veld2EndTimes(placed);
    if (conflictEnd.has(endTimeMin)) return { ok: false, failReason: "Veld 1 and Veld 2 same endTime" };
    if (age === "O11") {
      const o11OnVeld2 = placed.filter((p) => isOnVeld2(p.laneCode) && p.ageCategory === "O11");
      const overlapping = o11OnVeld2.filter((p) => toMinutes(p.startTime) < endTimeMin && toMinutes(p.endTime) > startMin);
      if (overlapping.length >= 1) return { ok: false, failReason: "O11 max 1 per field on Veld 2" };
    }
  } else {
    if (startMin < VELD2_3_START || endTimeMin > VELD2_3_END) return { ok: false, failReason: "Outside Veld 3 window (08:30–20:00)" };
    const allowedVeld3 = canUseVeld3(age) || (laneCode === "3ABCD" && canUseVeld1(age));
    if (!allowedVeld3) return { ok: false, failReason: "Veld 3 not allowed for this age" };
    if (age === "O10") {
      const o10OnVeld3 = placed.filter((p) => isOnVeld3(p.laneCode) && p.ageCategory === "O10");
      const overlapping = o10OnVeld3.filter((p) => toMinutes(p.startTime) < endTimeMin && toMinutes(p.endTime) > startMin);
      if (overlapping.length >= 2) return { ok: false, failReason: "O10 max 2 concurrent on Veld 3" };
    }
    if (age === "O11") {
      const o11OnVeld3 = placed.filter((p) => isOnVeld3(p.laneCode) && p.ageCategory === "O11");
      const overlapping = o11OnVeld3.filter((p) => toMinutes(p.startTime) < endTimeMin && toMinutes(p.endTime) > startMin);
      if (overlapping.length >= 1) return { ok: false, failReason: "O11 max 1 per field on Veld 3" };
    }
  }

  for (const lane of usedLanes) {
    const currentRelease = occupancy.get(lane) ?? 0;
    if (startMin < currentRelease) return { ok: false, failReason: laneCode === "1" ? "Field occupied (changeover)" : "Lane(s) occupied (changeover)" };
  }
  for (const lane of usedLanes) {
    occupancy.set(lane, occupiedUntil);
  }
  return { ok: true, endTimeMin };
}

const LANE_CODE_ORDER: LaneCode[] = [
  "1",
  "2A", "2B", "2C", "2D", "2AB", "2CD", "2ABC", "2BCD", "2ABCD",
  "3A", "3B", "3C", "3D", "3AB", "3CD", "3ABC", "3BCD", "3ABCD",
];

function sortLaneCode(a: LaneCode, b: LaneCode): number {
  return LANE_CODE_ORDER.indexOf(a) - LANE_CODE_ORDER.indexOf(b);
}

export function generatePlan(
  matches: MatchInput[],
  dateFilter: string | null
): PlanResult {
  const warnings: PlannerWarning[] = [];
  const errors: PlannerError[] = [];
  const scheduled: ScheduledMatch[] = [];
  const usedEarlyStart: boolean[] = [false];

  const list = dateFilter
    ? matches.filter((m) => m.date === dateFilter)
    : [...matches];

  if (list.length === 0) {
    return {
      success: true,
      scheduled: [],
      warnings: dateFilter ? [{ type: "info", message: "No matches for selected date." }] : [],
      errors: [],
    };
  }

  const date = list[0].date;

  /** Clone occupancy for backtracking. */
  const saveOccupancy = (occ: LaneOccupancy): LaneOccupancy =>
    new Map(occ);
  const restoreOccupancy = (occ: LaneOccupancy, saved: LaneOccupancy) => {
    occ.clear();
    saved.forEach((v, k) => occ.set(k, v));
  };

  const forced = list.filter((m) =>
    isMO16_1(m.teamInfo.teamId) || isMO14_1_or_MO18_1(m.teamInfo.teamId)
  );
  const rest = list.filter(
    (m) =>
      !isMO16_1(m.teamInfo.teamId) && !isMO14_1_or_MO18_1(m.teamInfo.teamId)
  );

  const youth = rest.filter((m) =>
    ["O7", "O8", "O9", "O10"].includes(m.teamInfo.ageCategory)
  );
  const older = rest.filter((m) =>
    ["O11", "O12", "O14", "O16", "O18"].includes(m.teamInfo.ageCategory)
  );

  const occupancy: LaneOccupancy = new Map();

  let lastFailReason: string | undefined;

  function placeOne(
    match: MatchInput,
    candidates: { lane: LaneCode; startMin: number }[],
    tryBacktrack: boolean
  ): boolean {
    lastFailReason = undefined;
    for (const { lane, startMin } of candidates) {
      const saved = saveOccupancy(occupancy);
      const result = tryPlace(match, lane, startMin, occupancy, scheduled, date);
      if (result.ok) {
        const dur = durationMinutes(match.teamInfo.ageCategory);
        if (startMin < PREFERRED_EARLIEST) usedEarlyStart[0] = true;
        scheduled.push({
          date,
          startTime: fromMinutes(startMin),
          endTime: fromMinutes(startMin + dur),
          team: match.team,
          teamId: match.teamInfo.teamId,
          ageCategory: match.teamInfo.ageCategory,
          laneCode: lane,
        });
        return true;
      }
      if (result.failReason) lastFailReason = result.failReason;
      restoreOccupancy(occupancy, saved);
    }
    if (tryBacktrack && scheduled.length > 0) {
      const last = scheduled.pop()!;
      const lastMatch = list.find((m) => m.team === last.team);
      if (lastMatch) {
        const lastLane = last.laneCode;
        const lastStart = toMinutes(last.startTime);
        const prevOcc = occupancyFromScheduled(scheduled);
        restoreOccupancy(occupancy, prevOcc);
        const altCandidates = buildCandidates(lastMatch, occupancy).filter(
          (c) => c.lane !== lastLane || c.startMin !== lastStart
        );
        if (placeOne(lastMatch, altCandidates, false)) {
          return placeOne(match, candidates, false);
        }
        scheduled.push(last);
        restoreOccupancy(occupancy, occupancyFromScheduled(scheduled));
      }
    }
    return false;
  }

  /** Earliest start: Veld 1 = field free; Veld 2/3 = only required lanes free. */
  function releaseForLaneCode(laneCode: LaneCode, occ: LaneOccupancy): number {
    const lanes = laneCode === "1" ? getFieldLanes(laneCode) : getUsedLanes(laneCode);
    let release = 0;
    for (const lane of lanes) {
      const r = occ.get(lane) ?? 0;
      if (r > release) release = r;
    }
    return release;
  }

  function buildCandidates(
    match: MatchInput,
    occ: LaneOccupancy,
    o12PlusFallback?: boolean
  ): { lane: LaneCode; startMin: number }[] {
    const age = match.teamInfo.ageCategory;
    const dur = durationMinutes(age);
    const candidates: { lane: LaneCode; startMin: number }[] = [];
    const slotsV2V3 = gridSlots(FALLBACK_EARLIEST, VELD2_3_END - dur);

    if (["O12", "O14", "O16", "O18"].includes(age)) {
      const v1Slots = gridSlots(VELD1_START, VELD1_END - dur);
      const release1 = occ.get("1") ?? 0;
      for (const s of v1Slots) {
        if (s >= release1) candidates.push({ lane: "1", startMin: s });
      }
      if (o12PlusFallback) {
        for (const lane of ["2ABCD", "3ABCD"] as LaneCode[]) {
          const release = releaseForLaneCode(lane, occ);
          for (const s of slotsV2V3) {
            if (s >= release) candidates.push({ lane, startMin: s });
          }
        }
      }
    } else if (age === "O11") {
      const laneSets: LaneCode[] = ["2ABC", "2BCD", "3ABC", "3BCD"];
      for (const lane of laneSets) {
        const release = releaseForLaneCode(lane, occ);
        for (const s of slotsV2V3) {
          if (s >= release) candidates.push({ lane, startMin: s });
        }
      }
    } else if (age === "O10") {
      const laneSets: LaneCode[] = ["3AB", "3CD", "2AB", "2CD"];
      for (const lane of laneSets) {
        const release = releaseForLaneCode(lane, occ);
        for (const s of slotsV2V3) {
          if (s >= release) candidates.push({ lane, startMin: s });
        }
      }
    } else {
      const laneSets: LaneCode[] = ["2A", "2B", "2C", "2D", "3A", "3B", "3C", "3D"];
      for (const lane of laneSets) {
        const release = releaseForLaneCode(lane, occ);
        for (const s of slotsV2V3) {
          if (s >= release) candidates.push({ lane, startMin: s });
        }
      }
    }

    return candidates.sort((a, b) => {
      const preferA = a.startMin >= PREFERRED_EARLIEST ? 0 : 1;
      const preferB = b.startMin >= PREFERRED_EARLIEST ? 0 : 1;
      if (preferA !== preferB) return preferA - preferB;
      const t = a.startMin - b.startMin;
      if (t !== 0) return t;
      return sortLaneCode(a.lane, b.lane);
    });
  }

  // 1) Place forced-window matches on Veld 1 (MO16-1, MO14-1, MO18-1)
  for (const match of forced) {
    const slots = forcedVeld1Slots(match.teamInfo.teamId);
    let placedForced = false;
    for (const { startMin } of slots) {
      const saved = saveOccupancy(occupancy);
      const result = tryPlace(match, "1", startMin, occupancy, scheduled, date);
      if (result.ok) {
        const dur = durationMinutes(match.teamInfo.ageCategory);
        if (startMin < PREFERRED_EARLIEST) usedEarlyStart[0] = true;
        scheduled.push({
          date,
          startTime: fromMinutes(startMin),
          endTime: fromMinutes(startMin + dur),
          team: match.team,
          teamId: match.teamInfo.teamId,
          ageCategory: match.teamInfo.ageCategory,
          laneCode: "1",
        });
        placedForced = true;
        break;
      }
      restoreOccupancy(occupancy, saved);
    }
    if (!placedForced) {
      errors.push({
        team: match.team,
        teamId: match.teamInfo.teamId,
        message: `Could not place ${match.team} in required time window on Veld 1.`,
        constraint: "MO16-1: 12:00–12:30; MO14-1/MO18-1: 10:20–16:00, Veld 1 only",
      });
    }
  }

  // 2) Place O7–O10 on Veld 2/3
  for (const match of youth) {
    const candidates = buildCandidates(match, occupancy);
    if (!placeOne(match, candidates, true)) {
      const age = match.teamInfo.ageCategory;
      const size = laneSetSize(age);
      const laneSetsDesc = age === "O10" ? "2AB, 2CD, 3AB, 3CD" : "2A–D, 3A–D";
      errors.push({
        team: match.team,
        teamId: match.teamInfo.teamId,
        message: `Could not place ${match.team}. Candidate fields: Veld 2, Veld 3. Lane-set size: ${size}. Tried: ${laneSetsDesc}.${lastFailReason ? ` Blocking: ${lastFailReason}` : ""}`,
        constraint: lastFailReason ?? "Lane occupied, window, or O10 max 2 on Veld 3",
      });
    }
  }

  // 3) Place O11 (Veld 2/3) and O12/O14/O16/O18 (Veld 1 first, then fallback to Veld 2/3)
  for (const match of older) {
    const age = match.teamInfo.ageCategory;
    if (age === "O11") {
      const candidates = buildCandidates(match, occupancy);
      if (!placeOne(match, candidates, true)) {
        const size = laneSetSize(age);
        errors.push({
          team: match.team,
          teamId: match.teamInfo.teamId,
          message: `Could not place ${match.team}. Candidate fields: Veld 2, Veld 3. Lane-set size: ${size}. Tried: 2ABC, 2BCD, 3ABC, 3BCD.${lastFailReason ? ` Blocking: ${lastFailReason}` : ""}`,
          constraint: lastFailReason ?? "O11 uses 3 lanes (ABC or BCD); max 1 per field",
        });
      }
    } else {
      const candidatesV1Only = buildCandidates(match, occupancy, false);
      let placed = placeOne(match, candidatesV1Only, true);
      if (!placed) {
        const candidatesWithFallback = buildCandidates(match, occupancy, true);
        placed = placeOne(match, candidatesWithFallback, true);
      }
      if (!placed) {
        const size = laneSetSize(age);
        errors.push({
          team: match.team,
          teamId: match.teamInfo.teamId,
          message: `Could not place ${match.team}. Candidate fields: Veld 1 (primary), then Veld 2, Veld 3 (fallback). Lane-set size: ${size}.${lastFailReason ? ` Blocking: ${lastFailReason}` : ""}`,
          constraint: lastFailReason ?? "O12/O14/O16/O18: Veld 1 first; fallback to Veld 2/3 when no Veld 1 slot",
        });
      }
    }
  }

  // Sort by start time, then lane code
  scheduled.sort(
    (a, b) =>
      toMinutes(a.startTime) - toMinutes(b.startTime) ||
      sortLaneCode(a.laneCode, b.laneCode)
  );

  if (usedEarlyStart[0]) {
    warnings.push({
      type: "early_start",
      message: "08:30 was used for at least one match to fit all matches before 20:00.",
    });
  }

  // Soft-rule warnings
  const byTeam = new Map(scheduled.map((s) => [s.teamId, s]));
  const mo14_2 = byTeam.get("MO14-2");
  const mo14_3 = byTeam.get("MO14-3");
  if (mo14_2 && mo14_3) {
    const s2 = toMinutes(mo14_2.startTime);
    const e2 = toMinutes(mo14_2.endTime);
    const s3 = toMinutes(mo14_3.startTime);
    const e3 = toMinutes(mo14_3.endTime);
    if (s2 < e3 && s3 < e2) {
      warnings.push({
        type: "soft",
        message: "MO14-2 and MO14-3 overlap in time (soft rule preferred no overlap).",
        teamId: "MO14-2 / MO14-3",
      });
    }
  }
  const jo10Wit = byTeam.get("JO10-Wit");
  if (jo10Wit && (jo10Wit.laneCode === "3AB" || jo10Wit.laneCode === "3CD")) {
    warnings.push({
      type: "soft",
      message: "JO10-Wit is on Veld 3 (soft preference was Veld 2 when available).",
      teamId: "JO10-Wit",
    });
  }
  const mo9Matches = scheduled.filter((s) => s.ageCategory === "O9" && s.teamId.startsWith("M"));
  const mo10Matches = scheduled.filter((s) => s.ageCategory === "O10" && s.teamId.startsWith("M"));
  if (mo9Matches.length && mo10Matches.length) {
    const sameTime = mo9Matches.some((m9) =>
      mo10Matches.some(
        (m10) =>
          toMinutes(m9.startTime) === toMinutes(m10.startTime)
      )
    );
    if (sameTime) {
      warnings.push({
        type: "soft",
        message: "MO9 and MO10 have matches at the same time (soft rule: spread as far apart as possible).",
      });
    }
  }
  const mo11_2 = byTeam.get("MO11-2");
  if (mo11_2 && toMinutes(mo11_2.startTime) >= toMinutes("12:00")) {
    warnings.push({
      type: "soft",
      message: "MO11-2 starts at or after 12:00 (soft preference: before 12:00).",
      teamId: "MO11-2",
    });
  }

  return {
    success: errors.length === 0,
    scheduled,
    warnings,
    errors,
  };
}
