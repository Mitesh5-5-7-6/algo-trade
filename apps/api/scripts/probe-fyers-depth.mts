/**
 * THROWAWAY PROBE — FYERS 50-level depth and last trades (PLAN.md 17.18.1).
 *
 * Answers the six questions FYERS's pages leave open
 * (docs/superpowers/specs/2026-12-15-order-flow-recording-design.md §4), on
 * NIFTY's current-month future, in one real session:
 *
 *   --part=depth   (the default; any time the market is open)
 *     Q1  is the future accepted, and how much data is it?
 *     Q2  are later packets partial, and is the level's `num` always there?
 *     Q3  the units of the two times; does the sequence rise by one?
 *     Q4  do packets carry trades (`quote`) as well as the book?
 *
 *   --part=trades  (after 15:20 only)
 *     Q5  for what share of volume is one SymbolUpdate one trade?
 *     Q6  does a second data connection disturb the trading process's feed?
 *
 * Record the answers in the design's §4, then DELETE THIS FILE: the measuring
 * apparatus is not the recorder, which is 17.18.2.
 *
 * Safety:
 *   - Market data only. It calls no order API and writes to no database. With
 *     FYERS_ACCESS_TOKEN set it does not open one either.
 *   - `depth` uses the tick-by-tick socket, which the trading process does not
 *     use. `trades` opens a second DATA socket on the token the trading process
 *     may be using, so it is refused before 15:20, when the last paper position
 *     is out, unless --trading-stopped says nothing is running.
 *   - It never reconnects: the first disconnect ends the run and is reported.
 *   - The token is never printed or written.
 *
 * Everything received is written raw to logs/order-flow-probe/ (gitignored)
 * first; the report is computed from that file, so --analyse=FILE repeats it
 * later with no market, token or network.
 *
 * Run from apps/api, after `pnpm build`:
 *
 *   # A token you hold. Touches no database.
 *   FYERS_APP_ID=... FYERS_ACCESS_TOKEN=... node scripts/probe-fyers-depth.mts
 *
 *   # The token the dashboard stored.
 *   node --env-file=../../.env.local scripts/probe-fyers-depth.mts --token-from-db --dns=1.1.1.1
 *
 * Optional: --check          show the contract, the token's expiry and the
 *                            window, and connect to nothing
 *           --minutes=15     how long to record (1 to 60; stops at 15:30)
 *           --symbol=NSE:NIFTY26DECFUT   instead of looking it up
 *           --token-db=NAME  the database holding the stored token
 *           --anytime        skip the market-hours check
 *           --tbt-url=ws://127.0.0.1:PORT   a local fake, for testing this file
 */
import { once } from "node:events";
import {
  createWriteStream,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import dns from "node:dns";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { constants, createGzip, gunzipSync, gzipSync } from "node:zlib";

const TBT_URL = "wss://rtsocket-api.fyers.in/versova";
const NSE_FO_URL = "https://public.fyers.in/sym_details/NSE_FO.csv";
const IST_OFFSET_MS = (5 * 60 + 30) * 60_000;
const OPEN = 9 * 60 + 15;
const BOOK_OUT = 15 * 60 + 20;
const CLOSE = 15 * 60 + 30;
const SESSION_MINUTES = CLOSE - OPEN;
const LEVELS = 50;
const CHANNEL = "1";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = join(HERE, "../../../logs/order-flow-probe");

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
const KNOWN = new Set([
  "part",
  "minutes",
  "symbol",
  "check",
  "analyse",
  "anytime",
  "trading-stopped",
  "token-from-db",
  "token-db",
  "dns",
  "tbt-url",
]);

// --- Vendor modules -----------------------------------------------------------
// `ws` and the SDK belong to packages/broker, so they resolve from there.

const brokerRequire = createRequire(
  join(HERE, "../../../packages/broker/package.json"),
);

interface Socket {
  on(event: "open", handler: () => void): void;
  on(
    event: "message",
    handler: (data: Buffer, isBinary: boolean) => void,
  ): void;
  on(event: "close", handler: (code: number, reason: Buffer) => void): void;
  on(event: "error", handler: (error: Error) => void): void;
  send(data: string): void;
  close(): void;
  terminate(): void;
  readonly readyState: number;
}
type SocketConstructor = new (
  url: string,
  options: { headers: Record<string, string>; handshakeTimeout: number },
) => Socket;

/** A protobuf wrapper: absent means "not sent", which is not the same as 0. */
type Wrapped = { value?: { toString(): string } | null } | null | undefined;
interface Level {
  price?: Wrapped;
  qty?: Wrapped;
  nord?: Wrapped;
  num?: Wrapped;
}
interface Feed {
  ticker?: string | null;
  depth?: {
    tbq?: Wrapped;
    tsq?: Wrapped;
    bids?: Level[];
    asks?: Level[];
  } | null;
  quote?: {
    ltp?: Wrapped;
    ltq?: Wrapped;
    ltt?: Wrapped;
    vtt?: Wrapped;
    vttDiff?: Wrapped;
  } | null;
  feedTime?: Wrapped;
  sendTime?: Wrapped;
  sequenceNo?: { toString(): string } | null;
}
interface Packet {
  feeds?: Record<string, Feed>;
  snapshot?: boolean | null;
  error?: boolean | null;
  msg?: string | null;
}
interface DataSocket {
  on(event: string, handler: (...detail: unknown[]) => void): void;
  connect(): void;
  subscribe(symbols: readonly string[]): unknown;
  close?(): void;
  disconnect?(): void;
}

const decodePacket = (frame: Buffer): Packet => {
  const { SocketMessage } = brokerRequire("fyers-api-v3/tbtsocket/msg.js") as {
    SocketMessage: { decode(b: Buffer): Packet };
  };
  return SocketMessage.decode(frame);
};

// --- The recording ------------------------------------------------------------

type Part = "depth" | "trades";
type Line =
  | { k: "head"; t: number; version: 1; part: Part; symbol: string }
  /** One binary frame of the tick-by-tick socket, untouched. */
  | { k: "tbt"; t: number; b: string }
  /** One SymbolUpdate, as the SDK delivered it. */
  | { k: "sym"; t: number; m: Record<string, unknown> }
  | { k: "ev"; t: number; e: string; d?: string };

interface Recorder {
  write(line: Line): void;
  finish(): Promise<void>;
}

/** Flushed every few seconds: a run that is killed still leaves its session. */
function openRecorder(file: string): Recorder {
  const gzip = createGzip();
  const out = createWriteStream(file);
  gzip.pipe(out);
  const flush = setInterval(() => {
    gzip.flush(constants.Z_SYNC_FLUSH);
  }, 3_000);
  let finished = false;
  return {
    // A socket still speaks while it closes; the file has ended by then.
    write: (line) => {
      if (!finished) gzip.write(`${JSON.stringify(line)}\n`);
    },
    finish: async () => {
      finished = true;
      clearInterval(flush);
      gzip.end();
      await once(out, "finish");
    },
  };
}

/** Reads a recording cut short too: everything up to its last whole line. */
function readRecording(file: string): Line[] {
  const text = gunzipSync(readFileSync(file), {
    finishFlush: constants.Z_SYNC_FLUSH,
  }).toString("utf8");
  return text
    .slice(0, text.lastIndexOf("\n") + 1)
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Line);
}

// --- Small helpers --------------------------------------------------------------

const ist = (ms: number) => new Date(ms + IST_OFFSET_MS);
const istMinute = (ms: number) =>
  ist(ms).getUTCHours() * 60 + ist(ms).getUTCMinutes();
const istStamp = (ms: number) =>
  ist(ms).toISOString().slice(0, 19).replace("T", " ");
const num = (w: Wrapped): number | null =>
  w === null || w === undefined ? null : Number(String(w.value ?? 0));
const pct = (part: number, whole: number) =>
  whole === 0 ? "n/a" : `${((100 * part) / whole).toFixed(1)}%`;
const mb = (bytes: number) => `${(bytes / 1e6).toFixed(1)} MB`;

function quantile(values: readonly number[], q: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return (
    sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? null
  );
}

/** Which unit an epoch number is in, by its size; a wrong one is decades off. */
function epochUnit(x: number): { unit: string; toMs: (v: number) => number } {
  if (x > 1e17) return { unit: "nanoseconds", toMs: (v) => v / 1e6 };
  if (x > 1e14) return { unit: "microseconds", toMs: (v) => v / 1e3 };
  if (x > 1e11) return { unit: "milliseconds", toMs: (v) => v };
  return { unit: "seconds", toMs: (v) => v * 1e3 };
}

/**
 * An error in words. Never the whole object: the SDK's HTTP errors carry the
 * request, and with it the token.
 */
function describe(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  if (typeof error === "object" && error !== null) {
    const r = error as Record<string, unknown>;
    const kept = ["type", "s", "code", "message"]
      .filter((key) => typeof r[key] === "string" || typeof r[key] === "number")
      .map((key) => `${key}=${String(r[key])}`);
    return kept.length > 0
      ? kept.join(" ")
      : "an object with no code or message";
  }
  return String(error);
}

// --- Q1–Q4: the book --------------------------------------------------------------

interface Side {
  price: number[];
  qty: number[];
}
interface Book {
  bid: Side;
  ask: Side;
}
const emptySide = (): Side => ({
  price: new Array<number>(LEVELS).fill(0),
  qty: new Array<number>(LEVELS).fill(0),
});
const emptyBook = (): Book => ({ bid: emptySide(), ask: emptySide() });

function applyLevels(
  side: Side,
  levels: readonly Level[],
  by: "num" | "position",
): void {
  levels.forEach((level, i) => {
    const at = by === "position" ? i : (num(level.num) ?? i);
    if (at < 0 || at >= LEVELS) return;
    const price = num(level.price);
    const qty = num(level.qty);
    if (price !== null) side.price[at] = price / 100;
    if (qty !== null) side.qty[at] = qty;
  });
}

/** A real book: both sides quoted, not crossed, each side in price order. */
function isOrdered(book: Book): boolean {
  const bids = book.bid.price.filter((p) => p > 0);
  const asks = book.ask.price.filter((p) => p > 0);
  const [bid, ask] = [book.bid.price[0] ?? 0, book.ask.price[0] ?? 0];
  return (
    bid > 0 &&
    ask > 0 &&
    bid < ask &&
    bids.every((p, i) => i === 0 || p < (bids[i - 1] ?? 0)) &&
    asks.every((p, i) => i === 0 || p > (asks[i - 1] ?? 0))
  );
}

function imbalance(book: Book): number {
  const total = (side: Side) => side.qty.reduce((a, b) => a + b, 0);
  const [b, a] = [total(book.bid), total(book.ask)];
  return a + b === 0 ? 0 : (b - a) / (b + a);
}

const sameBook = (a: Book, b: Book): boolean =>
  (["bid", "ask"] as const).every((side) =>
    (["price", "qty"] as const).every((field) =>
      a[side][field].every((v, i) => v === b[side][field][i]),
    ),
  );

function analyseDepth(lines: readonly Line[], symbol: string) {
  const frames = lines.filter((l) => l.k === "tbt");
  const byNum = emptyBook();
  const byPosition = emptyBook();
  const errors: string[] = [];
  const perMinute = new Map<number, { messages: number; bytes: number }>();
  const changedLevels: number[] = [];
  const gapsMs: number[] = [];
  const latencyMs: number[] = [];
  const imbalanceErrors: number[] = [];
  const steps = { one: 0, zero: 0, skipped: 0, missed: 0, backwards: 0 };
  const quoteFields = { ltp: 0, ltq: 0, ltt: 0, vtt: 0, vttDiff: 0 };
  let undecodable = 0;
  let otherSymbols = 0;
  let snapshots = 0;
  let updates = 0;
  let fullUpdates = 0;
  let levelsSeen = 0;
  let numAbsent = 0;
  let numOffPosition = 0;
  let orderedByNum = 0;
  let orderedByPosition = 0;
  let booksJudged = 0;
  let booksDiffer = 0;
  let withQuote = 0;
  let lastSequence: number | null = null;
  let lastAt: number | null = null;
  let firstFeedTime: number | null = null;
  let firstSendTime: number | null = null;

  for (const frame of frames) {
    const bytes = Buffer.from(frame.b, "base64");
    let packet: Packet;
    try {
      packet = decodePacket(bytes);
    } catch {
      undecodable += 1;
      continue;
    }
    if (packet.error === true) {
      errors.push(packet.msg ?? "an error with no message");
      continue;
    }
    const feeds = Object.values(packet.feeds ?? {});
    const feed = feeds.find((f) => f.ticker === symbol);
    otherSymbols += feeds.filter((f) => f.ticker !== symbol).length;
    if (feed === undefined) continue;

    const minute = Math.floor(frame.t / 60_000);
    const tally = perMinute.get(minute) ?? { messages: 0, bytes: 0 };
    tally.messages += 1;
    tally.bytes += bytes.length;
    perMinute.set(minute, tally);
    if (lastAt !== null) gapsMs.push(frame.t - lastAt);
    lastAt = frame.t;

    const feedTime = num(feed.feedTime);
    if (feedTime !== null && feedTime > 0) {
      firstFeedTime ??= feedTime;
      latencyMs.push(frame.t - epochUnit(feedTime).toMs(feedTime));
    }
    const sendTime = num(feed.sendTime);
    if (sendTime !== null && sendTime > 0) firstSendTime ??= sendTime;

    const sequence = Number(String(feed.sequenceNo ?? 0));
    if (lastSequence !== null && packet.snapshot !== true) {
      const step = sequence - lastSequence;
      if (step === 1) steps.one += 1;
      else if (step === 0) steps.zero += 1;
      else if (step < 0) steps.backwards += 1;
      else {
        steps.skipped += 1;
        steps.missed += step - 1;
      }
    }
    lastSequence = sequence;

    if (feed.quote !== null && feed.quote !== undefined) {
      withQuote += 1;
      for (const key of ["ltp", "ltq", "ltt", "vtt", "vttDiff"] as const)
        if (num(feed.quote[key]) !== null) quoteFields[key] += 1;
    }

    const bids = feed.depth?.bids ?? [];
    const asks = feed.depth?.asks ?? [];
    if (feed.depth === null || feed.depth === undefined) continue;
    for (const side of [bids, asks])
      side.forEach((level, i) => {
        levelsSeen += 1;
        const at = num(level.num);
        if (at === null) numAbsent += 1;
        else if (at !== i) numOffPosition += 1;
      });
    if (packet.snapshot === true) snapshots += 1;
    else {
      updates += 1;
      changedLevels.push(bids.length + asks.length);
      if (bids.length >= LEVELS && asks.length >= LEVELS) fullUpdates += 1;
    }

    applyLevels(byNum.bid, bids, "num");
    applyLevels(byNum.ask, asks, "num");
    applyLevels(byPosition.bid, bids, "position");
    applyLevels(byPosition.ask, asks, "position");
    if (snapshots > 0) {
      booksJudged += 1;
      if (isOrdered(byNum)) orderedByNum += 1;
      if (isOrdered(byPosition)) orderedByPosition += 1;
      if (!sameBook(byNum, byPosition)) {
        booksDiffer += 1;
        imbalanceErrors.push(
          Math.abs(imbalance(byNum) - imbalance(byPosition)),
        );
      }
    }
  }

  // The first and last minutes are cut short by the run itself.
  const whole = [...perMinute.entries()]
    .sort((a, b) => a[0] - b[0])
    .slice(1, -1)
    .map(([, v]) => v);
  const raw = Buffer.concat(frames.map((f) => Buffer.from(f.b, "base64")));
  const spanMinutes =
    frames.length < 2
      ? 0
      : ((frames.at(-1)?.t ?? 0) - (frames[0]?.t ?? 0)) / 60_000;
  const perSession = (bytes: number) =>
    spanMinutes === 0
      ? null
      : Math.round((bytes / spanMinutes) * SESSION_MINUTES);

  return {
    messages: [...perMinute.values()].reduce((a, v) => a + v.messages, 0),
    spanMinutes: Number(spanMinutes.toFixed(2)),
    from: frames[0] === undefined ? null : istStamp(frames[0].t),
    to: frames.length === 0 ? null : istStamp(frames.at(-1)?.t ?? 0),
    serverErrors: errors,
    undecodable,
    otherSymbols,
    q1: {
      messagesPerMinute: {
        wholeMinutes: whole.length,
        min: quantile(
          whole.map((m) => m.messages),
          0,
        ),
        median: quantile(
          whole.map((m) => m.messages),
          0.5,
        ),
        max: quantile(
          whole.map((m) => m.messages),
          1,
        ),
      },
      bytes: raw.length,
      bytesPerSession: perSession(raw.length),
      gzippedBytesPerSession:
        frames.length === 0 ? null : perSession(gzipSync(raw).length),
      longestSilenceMs:
        gapsMs.length === 0 ? null : Math.max(...gapsMs.map(Math.round)),
    },
    q2: {
      snapshots,
      updates,
      updatesCarryingAllLevels: fullUpdates,
      medianLevelsInAnUpdate: quantile(changedLevels, 0.5),
      levelsSeen,
      numAbsent,
      numOffPosition,
      booksJudged,
      orderedWhenPlacedByNum: orderedByNum,
      orderedWhenPlacedByPosition: orderedByPosition,
      booksDiffer,
      medianImbalanceError: quantile(imbalanceErrors, 0.5),
    },
    q3: {
      feedTimeSample: firstFeedTime,
      feedTimeUnit:
        firstFeedTime === null ? null : epochUnit(firstFeedTime).unit,
      sendTimeSample: firstSendTime,
      sendTimeUnit:
        firstSendTime === null ? null : epochUnit(firstSendTime).unit,
      receivedAfterFeedTimeMs: {
        median: quantile(latencyMs, 0.5),
        p95: quantile(latencyMs, 0.95),
      },
      sequenceSteps: steps,
    },
    q4: { packetsWithQuote: withQuote, fields: quoteFields },
  };
}

// --- Q5: the trades ---------------------------------------------------------------

function analyseTrades(lines: readonly Line[], symbol: string) {
  const rows = lines
    .filter((l) => l.k === "sym")
    .filter((l) => l.m["symbol"] === symbol);
  const read = (m: Record<string, unknown>, key: string): number | null =>
    typeof m[key] === "number" ? m[key] : null;
  const volume = {
    total: 0,
    single: 0,
    bundled: 0,
    lastQtyAboveRise: 0,
    noLastQty: 0,
  };
  const side = { buy: 0, sell: 0, between: 0, noQuote: 0 };
  const samples: Record<string, number | null>[] = [];
  let previous: {
    volume: number;
    bid: number | null;
    ask: number | null;
  } | null = null;
  let withVolume = 0;
  let quoteOnly = 0;
  let fell = 0;

  for (const { m } of rows) {
    const day = read(m, "vol_traded_today");
    const ltp = read(m, "ltp");
    if (day === null || ltp === null) continue;
    const bid = read(m, "bid_price");
    const ask = read(m, "ask_price");
    if (previous !== null) {
      const rise = day - previous.volume;
      if (rise < 0) fell += 1;
      else if (rise === 0) quoteOnly += 1;
      else {
        withVolume += 1;
        volume.total += rise;
        const last = read(m, "last_traded_qty");
        if (last === null) volume.noLastQty += rise;
        else if (last === rise) volume.single += rise;
        else if (last < rise) volume.bundled += rise;
        else volume.lastQtyAboveRise += rise;
        // The quote standing BEFORE the trade: the one beside it in the same
        // message is already what the trade left behind (design D3).
        if (
          previous.bid === null ||
          previous.ask === null ||
          previous.bid <= 0 ||
          previous.ask <= 0
        )
          side.noQuote += rise;
        else if (ltp >= previous.ask) side.buy += rise;
        else if (ltp <= previous.bid) side.sell += rise;
        else side.between += rise;
        if (samples.length < 20)
          samples.push({
            rise,
            last,
            ltp,
            bidBefore: previous.bid,
            askBefore: previous.ask,
          });
      }
    }
    previous = { volume: day, bid, ask };
  }
  const spanMinutes =
    rows.length < 2 ? 0 : ((rows.at(-1)?.t ?? 0) - (rows[0]?.t ?? 0)) / 60_000;
  return {
    updates: rows.length,
    updatesPerMinute:
      spanMinutes === 0 ? null : Math.round(rows.length / spanMinutes),
    from: rows[0] === undefined ? null : istStamp(rows[0].t),
    to: rows.length === 0 ? null : istStamp(rows.at(-1)?.t ?? 0),
    fieldsSeen: [...new Set(rows.flatMap((r) => Object.keys(r.m)))].sort(),
    withVolume,
    quoteOnly,
    volumeFell: fell,
    volume,
    side,
    samples,
  };
}

// --- The report ---------------------------------------------------------------------

/** Prints and writes the answers; false when the run answered nothing. */
function report(file: string): boolean {
  const lines = readRecording(file);
  const head = lines.find((l) => l.k === "head");
  if (head === undefined)
    throw new Error(`${file} has no header: not a recording of this probe`);
  const events = lines.filter((l) => l.k === "ev");
  console.log(
    `\n=== ${head.part === "depth" ? "Depth (Q1–Q4)" : "Trades (Q5, Q6)"} — ${head.symbol} ===`,
  );
  for (const e of events)
    console.log(
      `  ${istStamp(e.t).slice(11)}  ${e.e}${e.d === undefined ? "" : `: ${e.d}`}`,
    );

  let answers: unknown;
  let answered: boolean;
  if (head.part === "depth") {
    const r = analyseDepth(lines, head.symbol);
    answers = r;
    answered = r.messages > 0;
    for (const e of new Set(r.serverErrors))
      console.log(`  FYERS refused: ${e}`);
    if (r.messages === 0) {
      console.log("\n  NO DEPTH ARRIVED. Q2–Q4 are unanswered.");
      console.log(
        r.serverErrors.length > 0
          ? "  Q1: refused, for the reason above."
          : '  Q1 is unanswered too, not answered "no": a closed market, a symbol not accepted\n  and a plan without this feed all look like this.',
      );
    } else {
      console.log(
        `\n  sample ${r.from ?? ""} → ${r.to ?? ""} IST, ${String(r.messages)} messages`,
      );
      console.log("\n  Q1 accepted: yes");
      const m = r.q1.messagesPerMinute;
      console.log(
        m.wholeMinutes === 0
          ? "     messages a minute: too short a run to say"
          : `     messages a minute: median ${String(m.median)}, ${String(m.min)}–${String(m.max)} over ${String(m.wholeMinutes)} whole minutes`,
      );
      if (r.q1.bytesPerSession !== null)
        console.log(
          `     a full session at this rate: ${mb(r.q1.bytesPerSession)} raw, ${mb(r.q1.gzippedBytesPerSession ?? 0)} compressed (the open and close are busier than midday)`,
        );
      console.log(
        `     longest silence: ${String(r.q1.longestSilenceMs ?? "n/a")} ms`,
      );

      const q2 = r.q2;
      console.log(
        `\n  Q2 ${String(q2.snapshots)} full snapshot(s), ${String(q2.updates)} updates: ${pct(q2.updatesCarryingAllLevels, q2.updates)} carry all 100 levels, median ${String(q2.medianLevelsInAnUpdate ?? "n/a")}`,
      );
      console.log(
        `     num absent on ${String(q2.numAbsent)} of ${String(q2.levelsSeen)} levels; differs from the position on ${String(q2.numOffPosition)}`,
      );
      console.log(
        `     books in price order: ${pct(q2.orderedWhenPlacedByNum, q2.booksJudged)} placed by num, ${pct(q2.orderedWhenPlacedByPosition, q2.booksJudged)} placed as the SDK does`,
      );
      console.log(
        `     the SDK's book is wrong after ${pct(q2.booksDiffer, q2.booksJudged)} of messages${q2.medianImbalanceError === null ? "" : `; median imbalance error ${q2.medianImbalanceError.toFixed(3)}`}`,
      );
      if (q2.snapshots === 0)
        console.log("     no snapshot was seen, so no book could be judged");

      const q3 = r.q3;
      const s = q3.sequenceSteps;
      console.log(
        `\n  Q3 feed time in ${q3.feedTimeUnit ?? "— absent"}, send time in ${q3.sendTimeUnit ?? "— absent"}`,
      );
      console.log(
        `     received after feed time: median ${String(Math.round(q3.receivedAfterFeedTimeMs.median ?? NaN))} ms, p95 ${String(Math.round(q3.receivedAfterFeedTimeMs.p95 ?? NaN))} ms (includes this PC's clock error)`,
      );
      console.log(
        `     sequence: +1 ${String(s.one)} times, same ${String(s.zero)}, skipped ${String(s.skipped)} times (${String(s.missed)} numbers), backwards ${String(s.backwards)}`,
      );

      const q4 = r.q4;
      console.log(
        `\n  Q4 packets with a quote: ${String(q4.packetsWithQuote)} of ${String(r.messages)}`,
      );
      if (q4.packetsWithQuote > 0)
        console.log(
          `     fields: ${Object.entries(q4.fields)
            .map(([k, v]) => `${k} ${String(v)}`)
            .join(", ")}`,
        );
    }
    if (r.undecodable > 0)
      console.log(
        `\n  WARNING: ${String(r.undecodable)} frames did not decode`,
      );
  } else {
    const r = analyseTrades(lines, head.symbol);
    answers = r;
    answered = r.withVolume > 0;
    if (r.withVolume === 0) {
      console.log("\n  NO TRADES ARRIVED. Q5 is unanswered.");
    } else {
      const v = r.volume;
      console.log(
        `\n  sample ${r.from ?? ""} → ${r.to ?? ""} IST, ${String(r.updates)} updates (${String(r.updatesPerMinute)} a minute)`,
      );
      console.log(
        `\n  Q5 of the volume traded: ${pct(v.single, v.total)} came one trade to an update,`,
      );
      console.log(
        `     ${pct(v.bundled, v.total)} several trades to one, ${pct(v.lastQtyAboveRise + v.noLastQty, v.total)} neither can be said`,
      );
      console.log(
        `     signed by the quote before: buy ${pct(r.side.buy, v.total)}, sell ${pct(r.side.sell, v.total)}, between ${pct(r.side.between, v.total)}, no quote ${pct(r.side.noQuote, v.total)}`,
      );
      if (r.volumeFell > 0)
        console.log(
          `     WARNING: the day's volume fell ${String(r.volumeFell)} times`,
        );
    }
    const first = events[0]?.t ?? head.t;
    const last = events.at(-1)?.t ?? head.t;
    console.log(
      "\n  Q6 this probe cannot see the trading process. Read its log between",
    );
    console.log(
      `     ${istStamp(first)} and ${istStamp(last + 120_000)} IST for "fyers feed" warnings, and`,
    );
    console.log(
      "     Telegram for a silent-feed alert. None, with the process up, means no disturbance.",
    );
  }
  const reportFile = file.replace(/\.ndjson\.gz$/, "") + ".report.json";
  writeFileSync(
    reportFile,
    `${JSON.stringify({ symbol: head.symbol, part: head.part, answers }, null, 2)}\n`,
  );
  console.log(`\n  recording: ${file}\n  report   : ${reportFile}\n`);
  return answered;
}

// --- What it needs before it connects -------------------------------------------------

async function findFuture(): Promise<string> {
  const given = args.get("symbol");
  if (given !== undefined) {
    if (!/^NSE:[A-Z0-9&-]+FUT$/.test(given))
      throw new Error(
        `"${given}" is not an NSE future: the book to be recorded is NIFTY's current-month future`,
      );
    return given;
  }
  const { createInstrumentMaster, parseInstrumentFile } =
    await import("@neelkanth/broker");
  const response = await fetch(NSE_FO_URL, {
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok)
    throw new Error(
      `the FYERS symbol file answered HTTP ${String(response.status)}: pass --symbol=`,
    );
  const { instruments } = parseInstrumentFile(await response.text());
  const future = createInstrumentMaster(instruments).nearestFuture(
    "NIFTY",
    Date.now(),
  );
  if (future === null)
    throw new Error("no NIFTY future in the FYERS symbol file: pass --symbol=");
  return future.symbol;
}

async function loadToken(): Promise<string> {
  const held = args.has("token-from-db")
    ? undefined
    : process.env["FYERS_ACCESS_TOKEN"];
  if (held) return held;
  const uri = process.env["MONGO_URI"];
  const keyHex = process.env["TOKEN_ENCRYPTION_KEY"];
  if (!uri || !keyHex)
    throw new Error(
      "set FYERS_ACCESS_TOKEN to use a token you hold, or MONGO_URI and TOKEN_ENCRYPTION_KEY to read the one the dashboard stored",
    );
  const resolvers = (args.get("dns") ?? "").split(",").filter(Boolean);
  if (resolvers.length > 0) dns.setServers(resolvers);
  const { MongoClient } = await import("mongodb");
  const { BrokerTokensRepository } = await import("@neelkanth/db");
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 10_000 });
  await client.connect();
  try {
    const tokenDb = client.db(args.get("token-db"));
    const user = await tokenDb.collection("users").findOne({});
    if (!user)
      throw new Error(
        `no operator account in "${tokenDb.databaseName}": name the database with --token-db=`,
      );
    const stored = await new BrokerTokensRepository(
      tokenDb,
      keyHex,
    ).getDecryptedToken(user["userId"] as string);
    if (!stored)
      throw new Error(
        "no FYERS token stored — connect the broker from Settings first",
      );
    return stored.accessToken;
  } finally {
    await client.close();
  }
}

/** The expiry inside the token, or null when it cannot be read. */
function tokenExpiry(token: string): number | null {
  try {
    const body = JSON.parse(
      Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"),
    ) as { exp?: unknown };
    return typeof body.exp === "number" ? body.exp * 1000 : null;
  } catch {
    return null;
  }
}

/** When the recording must end — or why it must not begin. */
function windowEnd(part: Part, minutes: number): number {
  const now = Date.now();
  const end = now + minutes * 60_000;
  const minute = istMinute(now);
  if (part === "trades" && minute < BOOK_OUT && !args.has("trading-stopped"))
    throw new Error(
      "--part=trades opens a second data connection on the trading process's token, which may cut its feed: " +
        "run it from 15:20 IST, when the last paper position is out, or pass --trading-stopped if nothing is running",
    );
  if (args.has("anytime")) return end;
  const weekday = ist(now).getUTCDay();
  if (weekday === 0 || weekday === 6 || minute < OPEN || minute >= CLOSE)
    throw new Error(
      `the market is closed (${istStamp(now)} IST): run it between 09:15 and 15:30 on a trading day`,
    );
  const close = now - ((now + IST_OFFSET_MS) % 86_400_000) + CLOSE * 60_000;
  return Math.min(end, close);
}

// --- Recording ----------------------------------------------------------------------------

interface Run {
  symbol: string;
  authorization: string;
  endAt: number;
  recorder: Recorder;
  redact: (text: string) => string;
}

/** Resolves at `endAt`, on Ctrl+C, or when `stop` is called — whichever is first. */
function untilDone(endAt: number): {
  done: Promise<string>;
  stop: (why: string) => void;
} {
  let stop: (why: string) => void = () => undefined;
  const done = new Promise<string>((resolve) => {
    const timer = setTimeout(
      () => {
        finish("time is up");
      },
      Math.max(0, endAt - Date.now()),
    );
    const onInterrupt = () => {
      finish("stopped by the operator");
    };
    const finish = (why: string) => {
      clearTimeout(timer);
      process.off("SIGINT", onInterrupt);
      resolve(why);
    };
    process.on("SIGINT", onInterrupt);
    stop = finish;
  });
  return { done, stop };
}

async function recordDepth(run: Run, url: string): Promise<void> {
  const WebSocket = brokerRequire("ws") as SocketConstructor;
  const { recorder, symbol, redact } = run;
  const event = (e: string, d?: string) => {
    recorder.write({
      k: "ev",
      t: Date.now(),
      e,
      ...(d === undefined ? {} : { d: redact(d) }),
    });
    console.log(
      `  ${istStamp(Date.now()).slice(11)}  ${e}${d === undefined ? "" : `: ${redact(d)}`}`,
    );
  };
  const { done, stop } = untilDone(run.endAt);
  let frames = 0;

  const socket = new WebSocket(url, {
    headers: { Authorization: run.authorization },
    handshakeTimeout: 15_000,
  });
  let ping: NodeJS.Timeout | undefined;
  const quiet = setTimeout(() => {
    if (frames === 0) event("no data after 30 seconds — still listening");
  }, 30_000);

  socket.on("open", () => {
    event("connected");
    socket.send(
      JSON.stringify({
        type: 1,
        data: { subs: 1, symbols: [symbol], mode: "depth", channel: CHANNEL },
      }),
    );
    // Subscribing does not start the stream; resuming its channel does.
    socket.send(
      JSON.stringify({
        type: 2,
        data: { resumeChannels: [CHANNEL], pauseChannels: [] },
      }),
    );
    event("subscribed", symbol);
    ping = setInterval(() => {
      if (socket.readyState === 1) socket.send("ping");
    }, 1_000);
  });
  socket.on("message", (data, isBinary) => {
    if (data.length === 4 && data.toString() === "pong") return;
    if (!isBinary) {
      event("server text", data.toString().slice(0, 300));
      return;
    }
    frames += 1;
    if (frames === 1) event("first packet");
    recorder.write({ k: "tbt", t: Date.now(), b: data.toString("base64") });
  });
  socket.on("error", (error) => {
    event("error", describe(error));
  });
  socket.on("close", (code, reason) => {
    event(
      "closed",
      `code ${String(code)}${reason.length > 0 ? ` ${reason.toString()}` : ""}`,
    );
    stop("disconnected");
  });

  const why = await done;
  clearInterval(ping);
  clearTimeout(quiet);
  event("ended", `${why}, ${String(frames)} packets`);
  if (socket.readyState === 1) socket.close();
  else socket.terminate();
}

async function recordTrades(run: Run): Promise<void> {
  const { fyersDataSocket } = brokerRequire("fyers-api-v3") as {
    fyersDataSocket: {
      getInstance(token: string, logPath: string, logging: boolean): DataSocket;
    };
  };
  const { recorder, symbol, redact } = run;
  const event = (e: string, d?: string) => {
    recorder.write({
      k: "ev",
      t: Date.now(),
      e,
      ...(d === undefined ? {} : { d: redact(d) }),
    });
    console.log(
      `  ${istStamp(Date.now()).slice(11)}  ${e}${d === undefined ? "" : `: ${redact(d)}`}`,
    );
  };
  const { done, stop } = untilDone(run.endAt);
  let updates = 0;

  const socket = fyersDataSocket.getInstance(run.authorization, "", false);
  socket.on("connect", () => {
    event("connected");
    Promise.resolve(socket.subscribe([symbol])).then(
      () => {
        event("subscribed", symbol);
      },
      (error: unknown) => {
        event("subscribe failed", describe(error));
      },
    );
  });
  socket.on("message", (message) => {
    const m = message as Record<string, unknown>;
    if (m["symbol"] === undefined) {
      event("server message", describe(m));
      return;
    }
    updates += 1;
    if (updates === 1) event("first update");
    // Copied now: the SDK may reuse the object it hands over.
    recorder.write({ k: "sym", t: Date.now(), m: { ...m } });
  });
  socket.on("error", (error) => {
    event("error", describe(error));
  });
  socket.on("close", (...detail) => {
    event("closed", detail.map(describe).join(" ") || "no reason given");
    stop("disconnected");
  });
  // `autoreconnect` is left off: if the two connections fight over the token,
  // the first drop must end this one, not start a tug of war.
  socket.connect();

  const why = await done;
  event("ended", `${why}, ${String(updates)} updates`);
  if (typeof socket.close === "function") socket.close();
  else socket.disconnect?.();
}

/** The exit code: 0 answered, 2 ran and answered nothing. A refusal to run is 1. */
async function main(): Promise<0 | 2> {
  for (const key of args.keys())
    if (!KNOWN.has(key)) throw new Error(`unknown option --${key}`);
  const analyse = args.get("analyse");
  if (analyse !== undefined) return report(analyse) ? 0 : 2;

  const part = args.get("part") ?? "depth";
  if (part !== "depth" && part !== "trades")
    throw new Error("--part is depth or trades");
  const minutes = Number(args.get("minutes") ?? (part === "depth" ? 15 : 8));
  if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 60)
    throw new Error("--minutes is over 0 and at most 60");
  const url = args.get("tbt-url") ?? TBT_URL;
  // The token goes wherever this points, so only FYERS or this machine.
  if (url !== TBT_URL && !/^ws:\/\/127\.0\.0\.1:\d+$/.test(url))
    throw new Error(
      "--tbt-url may only be a fake on this machine: ws://127.0.0.1:PORT",
    );
  const appId = process.env["FYERS_APP_ID"];
  if (!appId) throw new Error("FYERS_APP_ID is not set");

  const check = args.has("check");
  const endAt = check ? Date.now() : windowEnd(part, minutes);
  const symbol = await findFuture();
  const token = await loadToken();
  const expiry = tokenExpiry(token);
  if (expiry !== null && expiry <= Date.now())
    throw new Error(
      `the FYERS token expired at ${istStamp(expiry)} IST — log in to FYERS from the dashboard Settings first`,
    );

  console.log("\n=== FYERS depth probe (PLAN.md 17.18.1) ===");
  console.log(`  part    : ${part}`);
  console.log(`  contract: ${symbol}`);
  console.log(
    `  token   : ${expiry === null ? "expiry not readable" : `valid to ${istStamp(expiry)} IST`}`,
  );
  if (check) {
    console.log("  --check : nothing was connected to\n");
    return 0;
  }
  console.log(
    `  until   : ${istStamp(endAt)} IST (Ctrl+C ends it early and still reports)\n`,
  );

  mkdirSync(OUT_DIR, { recursive: true });
  const file = join(
    OUT_DIR,
    `${istStamp(Date.now()).replace(" ", "_").replaceAll(":", "")}-${part}.ndjson.gz`,
  );
  const recorder = openRecorder(file);
  recorder.write({ k: "head", t: Date.now(), version: 1, part, symbol });
  const run: Run = {
    symbol,
    authorization: `${appId}:${token}`,
    endAt,
    recorder,
    redact: (text) => text.split(token).join("[token]"),
  };
  try {
    if (part === "depth") await recordDepth(run, url);
    else await recordTrades(run);
  } finally {
    await recorder.finish();
  }
  return report(file) ? 0 : 2;
}

main().then(
  // Exits outright: the SDK keeps timers of its own alive after it is closed.
  (code) => process.exit(code),
  (error: unknown) => {
    console.error(
      `\n${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exit(1);
  },
);
