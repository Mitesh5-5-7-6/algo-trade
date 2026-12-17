/**
 * Calibrated predictions from candles alone (PLAN.md 17.19): at every 5-minute
 * close, the probability that the index is UP, DOWN or SIDEWAYS 1, 3 and 5
 * candles later. Research only.
 *
 *   node --env-file=../../.env.local scripts/predict.mts walk-forward
 *   node --env-file=../../.env.local scripts/predict.mts day --date=2026-12-15
 *   node --env-file=../../.env.local scripts/predict.mts record [--dry-run]
 *
 *     [--symbol=NSE:NIFTY50-INDEX] [--before=YYYY-MM-DD]  (not for day)
 *     [--out=DIR] [--db=neelkanth_research] [--dns=1.1.1.1] [--json]
 *
 * `walk-forward` predicts every month after the first three from the months
 * before it, seals the predictions in a file, reads them back, and only then
 * grades them. `day` does that for the months before the day's, and shows for
 * each of the day's candles what that judgement allows: a percentage only
 * where percentages have been shown to be true. `record` keeps every finished
 * day's predictions and what happened, for the Charts page (17.20): run it
 * once the day's candles are stored. A day already kept is never changed.
 *
 * Reads `candles`. Only `record` writes to the database, and only to
 * `strategy_experiments`; `--dry-run` keeps nothing. Any database but the
 * research one or a scratch one is refused before anything connects:
 * `refusing "<name>": …`.
 * Predictions and reports go to --out, logs/predictions at the repo's root by
 * default, which git ignores. Each file is named by its fingerprint, so a
 * prediction once kept is never overwritten by a later one.
 *
 * Runs the BUILT code: `pnpm build` first, as for odds.
 */
import dns from "node:dns";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";
import { MongoClient } from "mongodb";
import { CandlesRepository } from "@neelkanth/db";
import { istDateKey, istDayStart } from "@neelkanth/core";

const [command = ""] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const args = new Map(
  process.argv
    .slice(2)
    .filter((a) => a.startsWith("--"))
    .map((a) => {
      const eq = a.indexOf("=");
      return eq === -1
        ? ([a.slice(2), "true"] as const)
        : ([a.slice(2, eq), a.slice(eq + 1)] as const);
    }),
);

function isoDate(name: string, fallback?: string): string {
  const value = args.get(name) ?? fallback;
  if (
    value === undefined ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    istDateKey(istDayStart(value)) !== value
  )
    throw new Error(
      `--${name} is an IST date, YYYY-MM-DD; got "${value ?? "nothing"}"`,
    );
  return value;
}

// The research database or a scratch one, nothing else — decided from the
// names alone, before connecting, as the other research CLIs do.
const RESEARCH = /^(neelkanth_research|neelkanth_(it|ci)_.+)$/;
const uri = process.env["MONGO_URI"];
if (!uri) throw new Error("MONGO_URI is not set");
const client = new MongoClient(uri);
const db = client.db(args.get("db"));
if (!RESEARCH.test(db.databaseName))
  throw new Error(
    `refusing "${db.databaseName}": predictions use only neelkanth_research or a scratch neelkanth_it_*/neelkanth_ci_* database`,
  );
if (command !== "walk-forward" && command !== "day" && command !== "record")
  throw new Error(
    `the command is walk-forward, day or record; got "${command}"`,
  );
const today = istDateKey(Date.now());
const tomorrow = istDateKey(istDayStart(today) + 86_400_000);
// A day's record waits only for its close, so today's counts once it is over.
const latest = command === "record" ? tomorrow : today;
const date = command === "day" ? isoDate("date") : isoDate("before", latest);
if (date > latest) throw new Error(`${date} has not happened yet`);

const { buildPool } = await import("../dist/odds/pool.js");
const { closedBars } = await import("../dist/odds/blind-walk.js");
const { loadCandlesBefore } = await import("../dist/odds/store.js");
const { predictWalk, gradeWalk } = await import("../dist/prediction/walk.js");
const { predictDay, gradeDay } = await import("../dist/prediction/day.js");
const { recordDays, keepDays, predictionReport } =
  await import("../dist/prediction/record.js");
type WalkReport = ReturnType<typeof gradeWalk>;
type JudgedScore = WalkReport["judged"][number];
type SealedWalk = ReturnType<typeof predictWalk>;

const symbol = args.get("symbol") ?? "NSE:NIFTY50-INDEX";
const json = args.get("json") === "true";
const out =
  args.get("out") ??
  fileURLToPath(new URL("../../../logs/predictions", import.meta.url));
const stem = `${symbol.replace(/[^A-Za-z0-9]+/g, "_")}-${date}`;
const resolvers = (args.get("dns") ?? "").split(",").filter(Boolean);
if (resolvers.length > 0) dns.setServers(resolvers);

const line = (label: string, value: string): void => {
  if (!json) console.log(`${label.padEnd(15)}${value}`);
};
const say = (text = ""): void => {
  if (!json) console.log(text);
};
const pct = (share: number): string => `${(share * 100).toFixed(1)}%`;
const signed = (n: number, digits: number): string =>
  `${n >= 0 ? "+" : ""}${n.toFixed(digits)}`;
const ahead = (horizon: number): string =>
  horizon === 1 ? "1 candle" : `${String(horizon)} candles`;

/** A file for this content alone: the same predictions, the same name. */
const fileFor = (kind: string, fingerprint: string, type: string): string =>
  join(out, `${stem}.${kind}-${fingerprint.slice(0, 12)}.${type}`);

/** Written, then read back: what is graded is what was kept. */
async function seal(walk: SealedWalk): Promise<SealedWalk> {
  await mkdir(out, { recursive: true });
  const file = fileFor("walk", walk.fingerprint, "json.gz");
  await writeFile(file, gzipSync(JSON.stringify(walk)));
  line("sealed", `${walk.fingerprint} in ${file}, before any was graded`);
  return JSON.parse(
    gunzipSync(await readFile(file)).toString("utf8"),
  ) as SealedWalk;
}

/** Better than the averages by this share of their score. */
const skill = (t: JudgedScore["score"]["direction"]): string =>
  t.averages === 0 ? "—" : signed((1 - t.model / t.averages) * 100, 2) + "%";

const row = (j: JudgedScore): void => {
  for (const [name, t, v] of [
    ["probabilities", j.score.probabilities, j.probabilities],
    ["direction", j.score.direction, j.direction],
  ] as const)
    say(
      `${j.arm.padEnd(11)} ${ahead(j.horizon).padEnd(10)} ${name.padEnd(14)} ${String(t.predictions).padStart(6)} ${String(t.sessions).padStart(8)} ${t.model.toFixed(4).padStart(8)} ${t.averages.toFixed(4).padStart(9)} ${skill(t).padStart(8)} ${(v.adjustedP < 0.001 ? "<0.001" : v.adjustedP.toFixed(3)).padStart(7)}  ${v.pass ? "PASS" : `no: ${v.failures.join("; ")}`}`,
    );
};
const head = (): void => {
  say(
    `${"reads".padEnd(11)} ${"ahead".padEnd(10)} ${"question".padEnd(14)} ${"graded".padStart(6)} ${"sessions".padStart(8)} ${"model".padStart(8)} ${"averages".padStart(9)} ${"better".padStart(8)} ${"p".padStart(7)}  passed`,
  );
};

function print(report: WalkReport): void {
  const { manifest } = report;
  line(
    "pool",
    `${String(manifest.sessions.count)} full sessions, ${manifest.sessions.from} .. ${manifest.sessions.to}; left out: ${
      manifest.excluded.length === 0
        ? "none"
        : manifest.excluded
            .map((e) => `${e.date} ${e.reason} (${String(e.bars)} bars)`)
            .join(", ")
    }`,
  );
  line(
    "months",
    `${manifest.folds.map((f) => f.test.fromDate.slice(0, 7)).join(", ")}: each predicted by models trained on every whole month before it, from ${manifest.folds[0]?.train.fromDate ?? "—"}`,
  );
  line(
    "outcome",
    `SIDEWAYS within ${String(manifest.config.sidewaysAtr)} × ATR(14) × √candles of the close, UP or DOWN beyond; inside the session only; ${String(report.ungraded)} predictions ungraded (they rest on the frozen bars a session ended in)`,
  );
  line(
    "scores",
    "Brier, lower is better, a session counting once. probabilities: UP, DOWN and SIDEWAYS against the training averages. direction: where it moved, UP against DOWN",
  );
  say();
  head();
  for (const j of report.judged) row(j);
  say();
  say("What the parts find (they decide nothing that is shown):");
  head();
  for (const j of report.components) row(j);
  say();
  say("Said against happened, in ten-point bands:");
  for (const j of report.judged) {
    const { up, down, sideways } = j.score.happened;
    const all = Math.max(1, up + down + sideways);
    say(
      `  ${ahead(j.horizon)}: happened UP ${pct(up / all)}, DOWN ${pct(down / all)}, SIDEWAYS ${pct(sideways / all)}`,
    );
    for (const [name, t] of [
      ["probabilities", j.score.probabilities],
      ["P(UP) if it moves", j.score.direction],
    ] as const)
      say(
        `    ${name.padEnd(18)} ${t.bands.map((b) => `${pct(b.said)} → ${pct(b.happened)} (${String(b.predictions)}${b.off ? ", off" : ""})`).join("  ")}`,
      );
  }
  say();
  say("Leans past 55/45 (a direction is not a trade: set it against costs):");
  for (const j of report.judged) {
    const l = j.score.lean;
    say(
      l.predictions === 0 || l.moved === 0
        ? `  ${ahead(j.horizon)}: none`
        : `  ${ahead(j.horizon)}: ${String(l.predictions)} on ${String(l.sessions)} sessions; right ${pct(l.right / l.moved)} of the ${String(l.moved)} that moved (95% ${pct(l.rightFrom ?? 0)} .. ${pct(l.rightTo ?? 1)} at best); ${signed(l.pointsInFavour ?? 0, 2)} points a prediction${l.pointsStandardError === null ? "" : ` ± ${l.pointsStandardError.toFixed(2)}`}`,
    );
  }
  say();
}

await client.connect();
try {
  const dryRun = args.get("dry-run") === "true";
  const writes = command === "record" && !dryRun;
  line("database", `${db.databaseName}${writes ? "" : " (reads only)"}`);
  const stored = await loadCandlesBefore(db, [symbol], "5m", date);
  // Today's last bar may have been stored while it was still forming.
  const from = istDayStart(today);
  const candles = [
    ...stored.filter((b) => b.ts < from),
    ...closedBars(
      stored.filter((b) => b.ts >= from),
      Date.now(),
    ).closed,
  ];
  const pool = buildPool(candles, { planDate: date });
  if (pool.sessions.length === 0)
    throw new Error(
      `no full 5-minute session of ${symbol} is stored before ${date}`,
    );
  line("subject", `${symbol}, sessions before ${date}`);
  const lastDate = pool.sessions.at(-1)?.date ?? date;
  const sealed = await seal(
    // A day and a record need only the model that is shown, and the month
    // still running; the parts and the whole months are walk-forward's.
    predictWalk(
      pool,
      command === "walk-forward"
        ? { symbol }
        : {
            symbol,
            arms: ["ALL"],
            through: command === "day" ? date : lastDate,
          },
    ),
  );

  if (command === "record") {
    const days = recordDays(sealed, pool);
    line(
      "days",
      `${String(days.length)} finished days predicted, ${days[0]?.manifest.date ?? "—"} .. ${days.at(-1)?.manifest.date ?? "—"}; the first three whole months are only learned from`,
    );
    if (dryRun) line("kept", "nothing (--dry-run)");
    else {
      const kept = await keepDays(db, days, Date.now());
      line(
        "kept",
        `${String(kept.added.length)} new in strategy_experiments, ${String(kept.same.length)} there already`,
      );
      if (kept.different.length > 0)
        line(
          "differ",
          `now come out differently, because their candles or the history before them changed, and stay as first kept (${String(kept.different.length)}): ${kept.different.slice(0, 5).join(", ")}${kept.different.length > 5 ? ", …" : ""}`,
        );
      const { totals } = await predictionReport(db, symbol);
      say();
      say(
        "ahead      predicted  right  wrong  barely moved  not graded  right %  a coin does as well",
      );
      for (const t of totals) {
        const { predicted, right, wrong, flat, notGraded } = t.tally;
        say(
          `${ahead(t.horizon).padEnd(10)} ${String(predicted).padStart(9)} ${String(right).padStart(6)} ${String(wrong).padStart(6)} ${String(flat).padStart(13)} ${String(notGraded).padStart(11)} ${(right + wrong === 0 ? "—" : pct(right / (right + wrong))).padStart(8)}  ${t.coin === null ? "—" : pct(t.coin)}`,
        );
      }
      say();
      for (const t of totals)
        line(
          ahead(t.horizon),
          t.proven ? "PROVEN" : `UNPROVEN: ${t.why ?? ""}`,
        );
      if (json) console.log(JSON.stringify({ kept, totals }));
    }
  } else if (command === "walk-forward") {
    const report = gradeWalk(sealed, pool);
    print(report);
    const file = fileFor("report", report.sealed, "json");
    await writeFile(file, JSON.stringify(report, null, 2));
    line("report", file);
    for (const j of report.judged)
      line(
        ahead(j.horizon),
        !j.probabilities.pass
          ? "NO PERCENTAGE: no better than averages, or not true to its word"
          : !j.direction.pass
            ? "MOVES or SIDEWAYS only: no direction is known"
            : "UP, DOWN and SIDEWAYS",
      );
    line(
      "limits",
      "candles alone: no order flow, no volume, no options. Earlier tasks have studied this same year, so a pass here earns a forward test, not trust; nothing here is a trade or a claim of profit",
    );
    if (json) console.log(JSON.stringify(report));
  } else {
    const dayStart = istDayStart(date);
    const held = await new CandlesRepository(db).findRange(
      symbol,
      "5m",
      dayStart,
      dayStart + 86_400_000,
    );
    const { closed, forming } = closedBars(held, Date.now());
    const day = predictDay({ date, pool, walk: sealed, day: closed });
    const file = fileFor("day", day.fingerprint, "json");
    await writeFile(file, JSON.stringify(day, null, 2));
    line("day", `${day.fingerprint} in ${file}, before any was graded`);
    // Every prediction is made and kept: only now what happened.
    const happened = gradeDay(day, closed, pool.barsPerSession);

    const { quality, verdicts, trainedOn } = day.manifest;
    line(
      "data",
      `${String(quality.used)} of ${String(quality.stored)} closed candles used (${quality.candles})${forming.length > 0 ? `, ${String(forming.length)} still forming left out` : ""}; yesterday is ${quality.previousSession}${quality.skipped.length > 0 ? `, because ${quality.skipped.join(", ")} is not a full session` : ""}; order flow ${quality.orderFlow}, volume ${quality.volume}`,
    );
    line("trained on", `${trainedOn.from} .. ${trainedOn.to}`);
    for (const v of verdicts)
      line(
        ahead(v.horizon),
        v.probabilities.pass
          ? v.direction.pass
            ? "shown: UP, DOWN and SIDEWAYS"
            : `shown: MOVES and SIDEWAYS only; direction failed: ${v.direction.failures.join("; ")}`
          : `nothing shown: ${v.probabilities.failures.join("; ")}`,
      );
    say();
    for (const [r, candle] of day.rows.entries()) {
      say(
        `${candle.at}  close ${candle.close.toFixed(2)}  ATR ${candle.atr.toFixed(2)}`,
      );
      for (const [h, prediction] of candle.horizons.entries()) {
        const { shown, evidence } = prediction;
        const result = happened[r]?.[h] ?? null;
        const words =
          shown.moves === null || shown.sideways === null
            ? "not known"
            : shown.up === null || shown.down === null
              ? `MOVES ${pct(shown.moves)}  SIDEWAYS ${pct(shown.sideways)}  (direction not known)`
              : `UP ${pct(shown.up)}  DOWN ${pct(shown.down)}  SIDEWAYS ${pct(shown.sideways)}  expected ${signed(shown.expectedPoints ?? 0, 1)}`;
        say(
          `  by ${prediction.until}  ${words.padEnd(62)} happened: ${result === null ? "—" : `${result.outcome} ${signed(result.points, 1)}`}`,
        );
        // Evidence for a side is shown only where a side may be.
        if (shown.up !== null)
          for (const side of ["up", "down"] as const)
            say(
              `           ${side === "up" ? "for UP:  " : "for DOWN:"} ${
                evidence[side]
                  .slice(0, 3)
                  .map((e) => `${e.words} (${signed(e.push, 2)})`)
                  .join(", ") || "nothing"
              }`,
            );
      }
    }
    if (day.rows.length === 0) say("no closed candle to predict from yet");
    if (json) console.log(JSON.stringify({ day, happened }));
  }
  if (command !== "record")
    line("kept", "in files only; nothing was written to a database");
} finally {
  await client.close();
}
