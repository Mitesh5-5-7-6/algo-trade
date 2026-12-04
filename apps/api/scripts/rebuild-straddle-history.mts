/**
 * PLAN.md 14.44 — skill 5's straddle for the sessions before the 14.23
 * archive began, rebuilt from the FYERS 5m history (price, volume, OI) of one
 * option expiry still listed, in the archive's own snapshot shape
 * (`src/learning/straddle-rebuild.ts`), so `scripts/regime-lab.mts` reads it
 * as it reads the archive.
 *
 *   pnpm --filter @neelkanth/api build
 *   node --env-file=../../.env.local scripts/rebuild-straddle-history.mts \
 *     --dns=1.1.1.1 --app-id=NP08ZVITTS-200 --token-from-db \
 *     --expiry=2026-12-29 --from=2026-08-03 [--to=2026-12-03] [--underlying=NIFTY] [--write]
 *   node --env-file=../../.env.local scripts/regime-lab.mts --dns=1.1.1.1 \
 *     --db=neelkanth_research --bars-db=neelkanth_research,neelkanth_paper
 *
 * NOT the archive's contract: the archive keeps the nearest expiry, and an
 * expired one cannot be fetched. Every rebuilt session reads the one expiry
 * given — for the December monthly, one to five months out, where the
 * premium moves with IV far more than with the day's decay. Exact for BANK
 * NIFTY only from the day after November's monthly expired.
 *
 * Market data only; never an order. A dry run unless --write, which keeps
 * the snapshots in `neelkanth_research.option_chain_snapshots` (one per
 * underlying and instant; a repeat is ignored). Never the paper database.
 */
import dns from "node:dns";
import { MongoClient } from "mongodb";
import {
  istDateKey,
  istDayStart,
  OptionChainSnapshotSchema,
  straddleDay,
  type OptionChainSnapshot,
} from "@neelkanth/core";
import { parseInstrumentFile } from "@neelkanth/broker";
import {
  BrokerTokensRepository,
  OptionChainSnapshotsRepository,
} from "@neelkanth/db";
import {
  neededStrikes,
  rebuildSession,
  type RebuildBar,
} from "../dist/learning/straddle-rebuild.js";

const args = new Map(
  process.argv
    .slice(2)
    .filter((a) => a.startsWith("--"))
    .map((a) => {
      const [k, v] = a.replace(/^--/, "").split("=");
      return [k, v ?? "true"] as const;
    }),
);
const servers = args.get("dns");
if (servers !== undefined) dns.setServers(servers.split(","));
const APP_ID = args.get("app-id") ?? process.env["FYERS_APP_ID"] ?? "";
const EXPIRY = args.get("expiry") ?? "";
const FROM = args.get("from") ?? "";
const TO = args.get("to") ?? istDateKey(Date.now());
const WRITE = args.has("write");
const DB = "neelkanth_research";
const EACH_SIDE = 10;
/** FYERS's Standard plan answers 50 history requests a minute (measured 2026-12-03: HTTP 429 past it). */
const DELAY_MS = Number(args.get("delay-ms") ?? "1300");
const RETRY_AFTER_MS = 61_000;
if (
  APP_ID === "" ||
  !/^\d{4}-\d{2}-\d{2}$/.test(EXPIRY) ||
  !/^\d{4}-\d{2}-\d{2}$/.test(FROM)
)
  throw new Error(
    "--app-id, --expiry=YYYY-MM-DD and --from=YYYY-MM-DD are required",
  );

const UNDERLYINGS = [
  { underlying: "NIFTY", index: "NSE:NIFTY50-INDEX", step: 50 },
  { underlying: "BANKNIFTY", index: "NSE:NIFTYBANK-INDEX", step: 100 },
] as const;
const DAY = 86_400_000;
/** FYERS answers at most 100 days of intraday bars a request. */
const MAX_DAYS = 90;

const client = new MongoClient(process.env["MONGO_URI"] ?? "");
await client.connect();

async function loadToken(): Promise<string> {
  const env = args.has("token-from-db")
    ? undefined
    : process.env["FYERS_ACCESS_TOKEN"];
  if (env) return env;
  const key = process.env["TOKEN_ENCRYPTION_KEY"];
  if (!key) throw new Error("TOKEN_ENCRYPTION_KEY is not set");
  // The token lives where the dashboard stored it: the trading database.
  const db = client.db();
  const user = await db.collection("users").findOne({});
  if (!user) throw new Error("no operator account in the users collection");
  const stored = await new BrokerTokensRepository(db, key).getDecryptedToken(
    String(user["userId"]),
  );
  if (!stored || stored.expiresAt <= Date.now())
    throw new Error(
      "no live FYERS token — log in to FYERS from the dashboard first",
    );
  return stored.accessToken;
}
const token = await loadToken();

let calls = 0;
/** 5m bars of a symbol over [from, to] (IST dates), with OI when asked. */
async function bars(
  symbol: string,
  from: string,
  to: string,
  oi: boolean,
): Promise<RebuildBar[]> {
  const out: RebuildBar[] = [];
  for (
    let start = istDayStart(from);
    start <= istDayStart(to);
    start += MAX_DAYS * DAY
  ) {
    const end = Math.min(start + (MAX_DAYS - 1) * DAY, istDayStart(to));
    const url = `https://api-t1.fyers.in/data/history?${new URLSearchParams({
      symbol,
      resolution: "5",
      date_format: "1",
      range_from: istDateKey(start),
      range_to: istDateKey(end),
      cont_flag: "1",
      ...(oi ? { oi_flag: "1" } : {}),
    }).toString()}`;
    let res: Response | undefined;
    let body: { s?: string; message?: string; candles?: number[][] } = {};
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await new Promise((r) =>
        setTimeout(r, attempt === 0 ? DELAY_MS : RETRY_AFTER_MS),
      );
      calls += 1;
      res = await fetch(url, {
        headers: { Authorization: `${APP_ID}:${token}`, version: "3" },
      });
      body = (await res.json().catch(() => ({}))) as typeof body;
      if (res.status !== 429) break;
      console.log(`  rate limited at call ${String(calls)} — waiting a minute`);
    }
    if (body.s !== "ok" && body.s !== "no_data")
      throw new Error(
        `${symbol} ${istDateKey(start)}: HTTP ${String(res?.status)} ${body.s ?? ""} ${body.message ?? ""}`,
      );
    for (const c of body.candles ?? []) {
      const [ts = 0, , , , close = 0, volume = 0, openInterest] = c;
      out.push({
        ts: ts * 1000,
        close,
        volume,
        ...(openInterest === undefined ? {} : { oi: openInterest }),
      });
    }
  }
  return out;
}

const csv = await (
  await fetch("https://public.fyers.in/sym_details/NSE_FO.csv")
).text();
const { instruments } = parseInstrumentFile(csv);

/** Keeps one underlying's snapshots as soon as they are built, so a cut-off run keeps what it finished. */
async function keep(underlying: string, kept: OptionChainSnapshot[]) {
  if (!WRITE) return;
  const repo = new OptionChainSnapshotsRepository(client.db(DB));
  await repo.ensureIndexes();
  let inserted = 0;
  for (const s of kept) if (await repo.insert(s)) inserted += 1;
  console.log(
    `${DB}.option_chain_snapshots: ${underlying} ${String(inserted)} kept, ${String(kept.length - inserted)} already there`,
  );
}

const ONLY = args.get("underlying");
for (const u of UNDERLYINGS.filter(
  (x) => ONLY === undefined || x.underlying === ONLY,
)) {
  const kept: OptionChainSnapshot[] = [];
  const listed = new Map<number, { CE?: string; PE?: string }>();
  for (const i of instruments)
    if (
      i.kind === "OPTION" &&
      i.underlying === u.underlying &&
      i.expiry !== undefined &&
      istDateKey(i.expiry) === EXPIRY &&
      i.strike !== undefined
    ) {
      const legs = listed.get(i.strike) ?? {};
      legs[i.optionType] = i.symbol;
      listed.set(i.strike, legs);
    }
  const expiry = [...instruments].find(
    (i) =>
      i.kind === "OPTION" &&
      i.underlying === u.underlying &&
      i.expiry !== undefined &&
      istDateKey(i.expiry) === EXPIRY,
  )?.expiry;
  if (expiry === undefined) {
    console.log(`${u.underlying}: no ${EXPIRY} expiry listed — skipped`);
    continue;
  }

  const index = (await bars(u.index, FROM, TO, false)).filter(
    (b) => istDateKey(b.ts) >= FROM && istDateKey(b.ts) <= TO,
  );
  const sessions = [...new Set(index.map((b) => istDateKey(b.ts)))].sort();
  // Each strike's first and last session needed.
  const span = new Map<number, [string, string]>();
  for (const date of sessions) {
    const day = index.filter((b) => istDateKey(b.ts) === date);
    for (const strike of neededStrikes(day, u.step, EACH_SIDE)) {
      if (!listed.has(strike)) continue;
      const s = span.get(strike);
      span.set(strike, s === undefined ? [date, date] : [s[0], date]);
    }
  }
  const legs = new Map<string, RebuildBar[]>();
  for (const [strike, [first, last]] of [...span].sort((a, b) => a[0] - b[0])) {
    // From a week earlier: the session before carries each leg's OI baseline.
    const from = istDateKey(istDayStart(first) - 7 * DAY);
    for (const side of ["CE", "PE"] as const) {
      const symbol = listed.get(strike)?.[side];
      if (symbol !== undefined)
        legs.set(
          `${String(strike)}|${side}`,
          await bars(symbol, from, last, true),
        );
    }
  }
  let made = 0;
  for (const date of sessions) {
    const snapshots = rebuildSession({
      underlying: u.underlying,
      date,
      expiry,
      strikeStep: u.step,
      strikesEachSide: EACH_SIDE,
      index,
      legs,
    }).map((s) => OptionChainSnapshotSchema.parse(s));
    kept.push(...snapshots);
    made += snapshots.length;
    const d = straddleDay(snapshots);
    const c = { SIDEWAYS: 0, TRENDING: 0, UNKNOWN: 0 };
    for (const p of d.points) c[p.regime] += 1;
    console.log(
      `  ${u.underlying.padEnd(9)} ${date}  snapshots ${String(snapshots.length).padStart(2)}  strike ${String(d.strike)}  sideways ${String(c.SIDEWAYS).padStart(2)}  trending ${String(c.TRENDING).padStart(2)}  unknown ${String(c.UNKNOWN).padStart(2)}`,
    );
  }
  console.log(
    `${u.underlying}: ${String(sessions.length)} sessions, ${String(span.size)} strikes, ${String(made)} snapshots (expiry ${EXPIRY})`,
  );
  await keep(u.underlying, kept);
}
console.log(`FYERS calls: ${String(calls)}`);

if (!WRITE) {
  console.log(
    "Dry run: nothing written (--write keeps them in neelkanth_research).",
  );
}
await client.close();
