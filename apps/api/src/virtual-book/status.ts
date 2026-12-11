import type { BookSignal, BookTrade } from "./day.js";
import { bookTable } from "./report.js";
import type { BookSettings } from "./settings.js";

/**
 * The virtual book's one status file (operator 2026-12-09: "make one file,
 * write everything inside, and update it after every candle's Time Machine
 * run"): the balance, the money trades, every candle's CE and PE plan with
 * why it was or was not bought, and the shadow book. Markdown, so it reads
 * on a phone or in the editor's preview. Pure: the records in, the text out.
 */

const IST_MS = 19_800_000;
const istClock = (ts: number, seconds = false): string =>
  new Date(ts + IST_MS).toISOString().slice(11, seconds ? 19 : 16);
const round2 = (n: number): number => Math.round(n * 100) / 100;
const level = (n: number): string =>
  round2(n).toLocaleString("en-IN", { maximumFractionDigits: 2 });
const rupees = (n: number): string =>
  `₹${Math.round(n).toLocaleString("en-IN")}`;
const percent = (s: BookSignal): number =>
  s.odds.replays > 0 ? Math.round((100 * s.odds.targetFirst) / s.odds.replays) : 0;
const stopAtr = (s: BookSignal): number =>
  s.atr > 0 ? Math.abs(s.entry - s.stop) / s.atr : Infinity;
const roomText = (r: number): string =>
  Number.isFinite(r) ? `${r.toFixed(1)}R` : "open";

/** Why a plan was, or was not, bought — each failed check with its value. */
export function decisionWords(s: BookSignal, settings: BookSettings): string {
  if (!s.check.three) {
    const why: string[] = [];
    if (!s.check.early) why.push(`after ${settings.lastCandle}`);
    if (!s.check.tightStop)
      why.push(`stop ${stopAtr(s).toFixed(2)} ATR > ${String(settings.maxStopAtr)}`);
    if (!s.check.oddsOk)
      why.push(`odds ${String(percent(s))}% < ${String(Math.round(settings.minTargetOdds * 100))}%`);
    return `no signal: ${why.join("; ")}`;
  }
  switch (s.money) {
    case "TAKEN":
      return "BOUGHT";
    case "RULE": {
      const why: string[] = [];
      if (!s.check.cprOk) why.push("wrong side of the CPR");
      if (!s.check.roomOk)
        why.push(`room ${roomText(s.reading.roomR)} < ${String(settings.minRoomR)}R`);
      return `not bought: ${why.join("; ")}`;
    }
    case "NOT_TRADED_SIDE":
      return `not bought: ${s.side} switched off`;
    case "NOT_ON_TIME":
      return "not bought: closed before the book was running";
    case "SIDE_BUSY":
      return `not bought: already holding ${s.side}`;
    case "DAY_STOPPED":
      return `not bought: day stopped after ${String(settings.maxLossesPerDay)} losses`;
    case "NO_PREMIUM":
      return `not bought: no option price${s.skip === null ? "" : ` (${s.skip})`}`;
    case "RISK_OVER_BUDGET":
      return `not bought: one lot risks more than ${rupees(settings.riskPerTrade)}`;
    case "NO_CASH":
      return "not bought: not enough cash";
  }
}

function result(t: BookTrade): string {
  const g = t.grade;
  const when = g.exitTs === null ? "" : ` at ${istClock(g.exitTs)}`;
  const price = g.exitPrice === null ? "" : ` ${String(round2(g.exitPrice))}`;
  switch (g.kind) {
    case "OPEN":
      return g.t1 ? "open, T1 hit" : "open";
    case "T2":
      return `T2${price}${when}${g.t3 ? ", T3 touched" : ""}`;
    case "STOP":
      return `stop${price}${when}${g.t1 ? " (T1 hit first)" : ""}`;
    case "CLOSE":
      return `closed${price}${when}${g.t1 ? ", T1 hit" : ""}`;
  }
}

const money = (t: BookTrade): string => (t.pnl === null ? "—" : rupees(t.pnl));
const rText = (t: BookTrade): string =>
  t.grossR === null ? "—" : t.grossR.toFixed(2);

const tick = (ok: boolean): string => (ok ? "✓" : "✗");

/** One side's plan at one candle, everything the book saw and did. */
function candleSide(
  x: BookSignal,
  s: BookSettings,
  trades: readonly BookTrade[],
): string[] {
  const lines = [
    `#### ${x.side} (${x.side === "CE" ? "bullish" : "bearish"}) — ${decisionWords(x, s)}`,
    "",
    `- NIFTY plan: entry ${level(x.entry)} · stop ${level(x.stop)} (${level(Math.abs(x.entry - x.stop))} points, ${stopAtr(x).toFixed(2)} ATR) · T1 ${level(x.t1)} · T2 ${level(x.t2)} · T3 ${level(x.t3)}`,
    `- Time Machine: target first ${String(percent(x))}% of ${x.odds.replays.toLocaleString("en-IN")} replays (needs ≥ ${String(Math.round(s.minTargetOdds * 100))}%) ${tick(x.check.oddsOk)} · verdict ${x.odds.verdict}`,
    `- Before ${s.lastCandle} ${tick(x.check.early)} · stop ≤ ${String(s.maxStopAtr)} ATR ${tick(x.check.tightStop)}`,
    `- CPR: ${x.reading.cpr.toLowerCase().replace("_", " ")} ${tick(x.check.cprOk)} · room to the next level ${roomText(x.reading.roomR)} ${tick(x.check.roomOk)} (needs ≥ ${String(s.minRoomR)}R)`,
  ];
  if (x.contract !== null) {
    const p = x.premium;
    lines.push(
      p === null
        ? `- Option ${x.contract}: no premium levels${x.skip === null ? "" : ` (${x.skip})`}`
        : `- Option ${x.contract}: entry ${String(round2(p.entry))} · stop ${String(round2(p.stop))} · T1 ${String(round2(p.t1))} · T2 ${String(round2(p.t2))} · T3 ${String(round2(p.t3))} (IV ${String(round2(p.iv))}%, delta ${String(round2(p.delta))})`,
    );
  }
  for (const t of trades.filter((t) => t.candle === x.candle && t.side === x.side))
    lines.push(
      t.book === "MONEY"
        ? `- Money book: ${String(t.lots)} lot${t.lots === 1 ? "" : "s"} (${String(t.qty)} qty), ${result(t)}${t.pnl === null ? "" : `, P&L ${rupees(t.pnl)}`}`
        : `- Shadow (one lot): ${result(t)}${t.grossR === null ? "" : `, ${t.grossR.toFixed(2)}R`}${t.pnl === null ? "" : `, ${rupees(t.pnl)}`}`,
    );
  return lines;
}

export interface StatusInput {
  date: string;
  /** The candle size, named in the title (17.15): each timeframe is its own book. */
  timeframe?: "1m" | "3m" | "5m" | "60m";
  /** When the file is written (epoch ms). */
  updatedAt: number;
  settings: BookSettings;
  openingBalance: number;
  closingBalance: number;
  signals: readonly BookSignal[];
  trades: readonly BookTrade[];
}

export function renderStatus(input: StatusInput): string {
  const { settings: s } = input;
  const moneyTrades = input.trades.filter((t) => t.book === "MONEY");
  const shadow = input.trades.filter((t) => t.book === "SHADOW");
  const last = input.signals.reduce<string | null>(
    (m, x) => (m === null || x.candle > m ? x.candle : m),
    null,
  );
  const realised = moneyTrades.reduce((sum, t) => sum + (t.pnl ?? 0), 0);
  const out: string[] = [];

  const size =
    input.timeframe === undefined
      ? ""
      : ` · ${String(parseInt(input.timeframe, 10))}-minute candles`;
  out.push(`# Virtual book — ${input.date}${size}`, "");
  out.push(
    `Updated ${istClock(input.updatedAt, true)} IST, ${last === null ? "before the first candle" : `after the ${last} candle`}.`,
    "",
  );
  out.push(
    `Balance ${rupees(input.closingBalance)} (opened ${rupees(input.openingBalance)}) · ` +
      `today's money P&L ${rupees(realised)} · Open money trades: ${String(moneyTrades.filter((t) => t.grade.kind === "OPEN").length)}`,
    "",
  );
  out.push(
    `Settings: ${s.tradeSides.join(" and ")} · ${rupees(s.riskPerTrade)} risk a trade · ` +
      `daily stop ${s.maxLossesPerDay > 0 ? `after ${String(s.maxLossesPerDay)} losses` : "off"} · ` +
      `rule: before ${s.lastCandle}, stop ≤ ${String(s.maxStopAtr)} ATR, target first ≥ ${String(Math.round(s.minTargetOdds * 100))}% · ` +
      `filters: right side of the CPR, room ≥ ${String(s.minRoomR)}R`,
    "",
  );

  out.push("## Money trades", "");
  if (moneyTrades.length === 0) out.push("None yet.", "");
  else {
    out.push(
      "| Candle | Side | Contract | Lots | Entry | Stop | T1 | T2 | T3 | Result | P&L |",
      "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    );
    for (const t of moneyTrades)
      out.push(
        `| ${t.candle} | ${t.side} | ${t.contract ?? "—"} | ${String(t.lots)} | ${String(round2(t.entry))} | ${String(round2(t.stop))} | ${String(round2(t.t1))} | ${String(round2(t.t2))} | ${String(round2(t.t3))} | ${result(t)} | ${money(t)} |`,
      );
    out.push("");
  }

  out.push("## Candle by candle (newest first)", "");
  const candles = [...new Set(input.signals.map((x) => x.candle))].sort((a, b) =>
    a < b ? 1 : -1,
  );
  for (const candle of candles) {
    const plans = input.signals
      .filter((x) => x.candle === candle)
      .sort((a, b) => a.side.localeCompare(b.side));
    const first = plans[0];
    if (first === undefined) continue;
    out.push(
      `### ${candle} candle — closed ${first.time}, ${first.onTime ? "decided live" : "before the book was running"}`,
      "",
      `NIFTY at the close ${level(first.entry)} · ATR ${level(first.atr)}`,
      "",
    );
    for (const x of plans) out.push(...candleSide(x, s, input.trades), "");
  }

  out.push("## Shadow book (every three-condition signal, one lot)", "");
  if (shadow.length === 0) out.push("None yet.", "");
  else {
    out.push(
      "| Candle | Side | Filters | Contract | Entry | Stop | T2 | Result | R | P&L |",
      "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    );
    for (const t of shadow)
      out.push(
        `| ${t.candle} | ${t.side} | ${t.filtersPass ? "passed" : "failed"} | ${t.contract ?? "—"} | ${String(round2(t.entry))} | ${String(round2(t.stop))} | ${String(round2(t.t2))} | ${result(t)} | ${rText(t)} | ${money(t)} |`,
      );
    out.push("");
    out.push(
      "| Book | Side | Filters | Trades | T1 | T2 | T3 | Stop | Closed | Open | Avg R | P&L |",
      "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    );
    for (const r of bookTable(input.trades).filter((r) => r.trades > 0))
      out.push(
        `| ${r.book.toLowerCase()} | ${r.side} | ${r.filters.toLowerCase()} | ${String(r.trades)} | ${String(r.t1)} | ${String(r.t2)} | ${String(r.t3)} | ${String(r.stop)} | ${String(r.close)} | ${String(r.open)} | ${r.avgR === null ? "—" : r.avgR.toFixed(2)} | ${r.pnl === null ? "—" : rupees(r.pnl)} |`,
      );
    out.push("");
  }
  return out.join("\n");
}
