"use client";

import { useCallback, useState } from "react";
import { parseCsv, parseTeamName, generatePlan } from "@/lib/planner/planner";
import type { MatchInput, PlanResult } from "@/lib/planner/types";
import { assignReferees } from "@/lib/referees/referee-planner";
import type {
  RefereeAssignmentResult,
  ScheduledMatchWithReferee,
} from "@/lib/referees/types";

/** Club notation: full-field on Veld 2/3 display as "2" or "3"; partial and Veld 1 unchanged. */
function formatLaneCode(laneCode: string): string {
  if (laneCode === "2ABCD") return "2";
  if (laneCode === "3ABCD") return "3";
  return laneCode;
}

/** Format date string for display (Dutch locale). */
function formatDate(dateStr: string): string {
  const d = new Date(dateStr + "T00:00:00");
  if (Number.isNaN(d.getTime())) return dateStr;
  return d.toLocaleDateString("nl-NL", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

export default function Home() {
  const [csvRows, setCsvRows] = useState<{ date: string; team: string }[]>([]);
  const [csvErrors, setCsvErrors] = useState<string[]>([]);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [result, setResult] = useState<PlanResult | null>(null);
  const [refereeResult, setRefereeResult] = useState<RefereeAssignmentResult | null>(
    null
  );
  const [viewGrouped, setViewGrouped] = useState(false);

  const onFileChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        const text = String(reader.result ?? "");
        const { rows, errors } = parseCsv(text);
        setCsvRows(rows);
        setCsvErrors(errors);
        const dates = [...new Set(rows.map((r) => r.date))].sort();
        setSelectedDate(dates.length === 1 ? dates[0]! : dates[0] ?? null);
        setResult(null);
        setRefereeResult(null);
      };
      reader.readAsText(file, "UTF-8");
    },
    []
  );

  const dates = [...new Set(csvRows.map((r) => r.date))].sort();

  const handleGenerate = useCallback(() => {
    const matches: MatchInput[] = csvRows.map((row) => ({
      date: row.date,
      team: row.team,
      teamInfo: parseTeamName(row.team),
    }));
    const planDates = [...new Set(csvRows.map((r) => r.date))].sort();
    const scheduledAll: PlanResult["scheduled"] = [];
    const warnings: PlanResult["warnings"] = [];
    const errors: PlanResult["errors"] = [];
    let success = true;

    for (const date of planDates) {
      const plan = generatePlan(matches, date);
      scheduledAll.push(...plan.scheduled);
      warnings.push(...plan.warnings);
      errors.push(...plan.errors);
      if (!plan.success) success = false;
    }

    scheduledAll.sort(
      (a, b) =>
        a.date.localeCompare(b.date) ||
        a.startTime.localeCompare(b.startTime) ||
        a.laneCode.localeCompare(b.laneCode)
    );

    setResult({ success, scheduled: scheduledAll, warnings, errors });
    setRefereeResult(assignReferees(scheduledAll));
  }, [csvRows]);

  const allScheduled: ScheduledMatchWithReferee[] =
    refereeResult?.scheduled ?? [];
  const scheduled =
    dates.length > 1 && selectedDate
      ? allScheduled.filter((s) => s.date === selectedDate)
      : allScheduled;
  const byField = (field: "1" | "2" | "3") =>
    scheduled.filter((s) =>
      field === "1" ? s.laneCode === "1" : s.laneCode.startsWith(String(field))
    );

  return (
    <div className="min-h-screen bg-zinc-50 font-sans text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100">
      <main className="mx-auto max-w-4xl px-4 py-8">
        <h1 className="mb-6 text-2xl font-semibold tracking-tight">
          Match planner (MVP1)
        </h1>

        <section className="mb-8 rounded-lg border border-zinc-200 bg-white p-4 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
          <h2 className="mb-3 text-lg font-medium">CSV upload</h2>
          <p className="mb-2 text-sm text-zinc-600 dark:text-zinc-400">
            Headers: <code className="rounded bg-zinc-100 px-1 dark:bg-zinc-800">date</code>,{" "}
            <code className="rounded bg-zinc-100 px-1 dark:bg-zinc-800">team</code>. One home match per row.
          </p>
          <input
            type="file"
            accept=".csv,text/csv"
            onChange={onFileChange}
            className="block w-full text-sm file:mr-4 file:rounded-md file:border-0 file:bg-zinc-100 file:px-3 file:py-2 file:text-sm file:font-medium file:text-zinc-700 hover:file:bg-zinc-200 dark:file:bg-zinc-800 dark:file:text-zinc-200 dark:hover:file:bg-zinc-700"
          />
          {csvRows.length > 0 && (
            <>
              <p className="mt-3 text-sm text-zinc-600 dark:text-zinc-400">
                Parsed <strong>{csvRows.length}</strong> row{csvRows.length !== 1 ? "s" : ""}.
                {csvErrors.length > 0 && (
                  <span className="text-amber-600 dark:text-amber-400">
                    {" "}{csvErrors.length} parse error{csvErrors.length !== 1 ? "s" : ""}.
                  </span>
                )}
              </p>
              <details className="mt-2">
                <summary className="cursor-pointer text-sm text-zinc-500 dark:text-zinc-400">
                  Preview first 10 rows
                </summary>
                <pre className="mt-1 overflow-auto rounded bg-zinc-100 p-2 text-xs dark:bg-zinc-800">
                  {csvRows
                    .slice(0, 10)
                    .map((r) => `${r.date}, ${r.team}`)
                    .join("\n")}
                </pre>
              </details>
            </>
          )}
          {csvErrors.length > 0 && (
            <ul className="mt-2 list-inside list-disc text-sm text-amber-600 dark:text-amber-400">
              {csvErrors.map((err, i) => (
                <li key={i}>{err}</li>
              ))}
            </ul>
          )}
        </section>

        {dates.length > 0 && (
          <section className="mb-6 rounded-lg border border-zinc-200 bg-white p-4 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
            <h2 className="mb-3 text-lg font-medium">Date &amp; generate</h2>
            {dates.length > 1 ? (
              <div className="mb-3">
                <p className="mb-2 text-sm text-zinc-600 dark:text-zinc-400">
                  Planning and referee assignment run for all{" "}
                  <strong>{dates.length}</strong> dates in the CSV.
                </p>
                <label htmlFor="date-select" className="mr-2 text-sm">
                  Schedule view:
                </label>
                <select
                  id="date-select"
                  value={selectedDate ?? ""}
                  onChange={(e) => setSelectedDate(e.target.value || null)}
                  className="rounded border border-zinc-300 bg-white px-2 py-1 text-sm dark:border-zinc-600 dark:bg-zinc-800"
                >
                  {dates.map((d) => (
                    <option key={d} value={d}>
                      {formatDate(d)} ({d})
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <p className="mb-3 text-sm text-zinc-600 dark:text-zinc-400">
                Date: <strong>{selectedDate ?? dates[0]}</strong>
              </p>
            )}
            <button
              type="button"
              onClick={handleGenerate}
              className="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
            >
              Generate planning
            </button>
          </section>
        )}

        {result && (
          <>
            {(result.warnings.length > 0 ||
              result.errors.length > 0 ||
              (refereeResult?.warnings.length ?? 0) > 0) && (
              <section className="mb-6 rounded-lg border border-amber-200 bg-amber-50 p-4 dark:border-amber-800 dark:bg-amber-950/30">
                <h2 className="mb-2 text-lg font-medium text-amber-800 dark:text-amber-200">
                  Warnings &amp; errors
                </h2>
                {result.errors.length > 0 && (
                  <ul className="mb-2 list-inside list-disc text-sm text-red-700 dark:text-red-300">
                    {result.errors.map((err, i) => (
                      <li key={i}>
                        <strong>{err.team}</strong>: {err.message}
                        {err.constraint && (
                          <span className="text-zinc-600 dark:text-zinc-400">
                            {" "}({err.constraint})
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                {result.warnings.length > 0 && (
                  <ul className="mb-2 list-inside list-disc text-sm text-amber-800 dark:text-amber-200">
                    {result.warnings.map((w, i) => (
                      <li key={`plan-w-${i}`}>
                        {w.teamId && `[${w.teamId}] `}
                        {w.message}
                      </li>
                    ))}
                  </ul>
                )}
                {refereeResult && refereeResult.warnings.length > 0 && (
                  <ul className="list-inside list-disc text-sm text-amber-800 dark:text-amber-200">
                    {refereeResult.warnings.map((w, i) => (
                      <li key={`ref-w-${i}`}>
                        {w.matchTeamId && `[${w.matchTeamId}] `}
                        {w.message}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}

            <section className="rounded-lg border border-zinc-200 bg-white shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
              <div className="flex items-center justify-between border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
                <h2 className="text-lg font-medium">Schedule</h2>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={viewGrouped}
                    onChange={(e) => setViewGrouped(e.target.checked)}
                  />
                  Group by field (lane codes still shown)
                </label>
              </div>
              <div className="overflow-x-auto">
                {viewGrouped ? (
                  <div className="p-4">
                    {(["1", "2", "3"] as const).map((field) => {
                      const rows = byField(field);
                      if (rows.length === 0) return null;
                      return (
                        <div key={field} className="mb-6 last:mb-0">
                          <h3 className="mb-2 font-medium text-zinc-700 dark:text-zinc-300">
                            Veld {field}
                          </h3>
                          <table className="w-full border-collapse text-sm">
                            <thead>
                              <tr className="border-b border-zinc-200 dark:border-zinc-700">
                                <th className="py-2 text-left font-medium">Datum</th>
                                <th className="py-2 text-left font-medium">Start</th>
                                <th className="py-2 text-left font-medium">Team</th>
                                <th className="py-2 text-left font-medium">Lane</th>
                                <th className="py-2 text-left font-medium">Scheids</th>
                              </tr>
                            </thead>
                            <tbody>
                              {rows.map((s, i) => (
                                <tr
                                  key={i}
                                  className="border-b border-zinc-100 dark:border-zinc-800"
                                >
                                  <td className="py-2">{formatDate(s.date)}</td>
                                  <td className="py-2">{s.startTime}</td>
                                  <td className="py-2">{s.team}</td>
                                  <td className="py-2 font-mono">{formatLaneCode(s.laneCode)}</td>
                                  <td className="py-2">{s.referee}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <table className="w-full border-collapse text-sm">
                    <thead>
                      <tr className="border-b border-zinc-200 bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-800/50">
                        <th className="py-2 pl-4 text-left font-medium">Datum</th>
                        <th className="py-2 text-left font-medium">Start time</th>
                        <th className="py-2 text-left font-medium">Team</th>
                        <th className="py-2 text-left font-medium">Veld/Lane</th>
                        <th className="py-2 pr-4 text-left font-medium">Scheids</th>
                      </tr>
                    </thead>
                    <tbody>
                      {scheduled.map((s, i) => (
                        <tr
                          key={i}
                          className="border-b border-zinc-100 dark:border-zinc-800"
                        >
                          <td className="py-2 pl-4">{formatDate(s.date)}</td>
                          <td className="py-2">{s.startTime}</td>
                          <td className="py-2">{s.team}</td>
                          <td className="py-2 font-mono">{formatLaneCode(s.laneCode)}</td>
                          <td className="py-2 pr-4">{s.referee}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </section>

            {refereeResult &&
              refereeResult.loadSummary.some((r) => r.total > 0) && (
                <section className="mt-6 rounded-lg border border-zinc-200 bg-white shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
                  <div className="border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
                    <h2 className="text-lg font-medium">Referee load summary</h2>
                    <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
                      Team referee assignments across all dates in this import
                      (Sen internal refs included).
                    </p>
                  </div>
                  <div className="overflow-x-auto p-4">
                    <table className="w-full border-collapse text-sm">
                      <thead>
                        <tr className="border-b border-zinc-200 dark:border-zinc-700">
                          <th className="py-2 text-left font-medium">Team</th>
                          <th className="py-2 text-left font-medium">Total</th>
                          <th className="py-2 text-left font-medium">
                            Per date
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {refereeResult.loadSummary.map((row) => (
                          <tr
                            key={row.teamId}
                            className="border-b border-zinc-100 dark:border-zinc-800"
                          >
                            <td className="py-2">
                              {row.team}{" "}
                              <span className="font-mono text-xs text-zinc-500">
                                ({row.teamId})
                              </span>
                            </td>
                            <td className="py-2 font-medium">{row.total}</td>
                            <td className="py-2 text-zinc-700 dark:text-zinc-300">
                              {Object.entries(row.byDate)
                                .sort(([a], [b]) => a.localeCompare(b))
                                .map(
                                  ([d, n]) =>
                                    `${formatDate(d)}: ${n}`
                                )
                                .join(" · ") || "—"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}
          </>
        )}
      </main>
    </div>
  );
}
