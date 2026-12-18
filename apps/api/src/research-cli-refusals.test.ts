import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it } from "vitest";

/**
 * Task 19.3 (design §8 D3): the replay and validation CLIs refuse any
 * database but the research one or a scratch one — before they connect, so
 * the operator skills that wrap them can only reach research data.
 *
 * Run for real, against a port nothing listens on: a CLI that connected
 * first would hang on server selection instead of refusing.
 */

const script = (name: string) =>
  fileURLToPath(new URL(`../scripts/${name}`, import.meta.url));

/** Nothing listens on port 1; a connection fails after 500 ms. */
const NOWHERE = (db: string) =>
  `mongodb://127.0.0.1:1/${db}?serverSelectionTimeoutMS=500`;

// Each run blocks this thread. Without a turn of the event loop in between,
// vitest hears nothing for the whole file and gives up on it after a minute.
beforeEach(
  () =>
    new Promise<void>((resolve) => {
      setImmediate(resolve);
    }),
);

function run(cli: string, args: string[], mongoUri: string) {
  const result = spawnSync(process.execPath, [script(cli), ...args], {
    env: {
      PATH: process.env["PATH"] ?? "",
      SystemRoot: process.env["SystemRoot"] ?? "",
      MONGO_URI: mongoUri,
    },
    encoding: "utf8",
    timeout: 20_000,
  });
  return { status: result.status, stderr: result.stderr };
}

const REFUSED = (db: string) =>
  new RegExp(
    `refusing "${db}": .*only neelkanth_research or a scratch neelkanth_it_\\*/neelkanth_ci_\\* database`,
  );

describe("replay.mts refuses a database it must not touch (19.3)", () => {
  it("refuses one named by --db, before connecting", () => {
    const r = run(
      "replay.mts",
      ["--db=neelkanth_paper"],
      NOWHERE("neelkanth_research"),
    );
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(REFUSED("neelkanth_paper"));
  });

  it("refuses the one MONGO_URI names when --db is absent", () => {
    for (const db of ["neelkanth", "neelkanth_live"]) {
      const r = run("replay.mts", [], NOWHERE(db));
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(REFUSED(db));
    }
  });

  it("lets the research and scratch databases through", () => {
    for (const db of ["neelkanth_research", "neelkanth_it_replay"]) {
      const r = run("replay.mts", [`--db=${db}`], NOWHERE("neelkanth"));
      // Past the guard: it fails later, on a missing argument or the
      // connection, but never with a refusal.
      expect(r.status).not.toBe(0);
      expect(r.stderr).not.toMatch(/refusing/);
    }
  });
});

/**
 * The historical backfill writes the research dataset, so it takes the same
 * rule. Before it had one, it wrote to whichever database MONGO_URI named —
 * and the operator's env file names the paper database, where a year of
 * broker history would have landed beside the paper session's own bars.
 */
describe("backfill-candles.mts writes history only to research", () => {
  it("refuses a trading database named by --db, before connecting", () => {
    const r = run(
      "backfill-candles.mts",
      ["--db=neelkanth_paper"],
      NOWHERE("neelkanth_research"),
    );
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(REFUSED("neelkanth_paper"));
  });

  it("refuses the one MONGO_URI names when --db is absent", () => {
    for (const db of ["neelkanth_paper", "neelkanth", "neelkanth_live"]) {
      const r = run("backfill-candles.mts", [], NOWHERE(db));
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(REFUSED(db));
    }
  });

  it("lets --db choose research or scratch over the one MONGO_URI names", () => {
    for (const db of ["neelkanth_research", "neelkanth_it_backfill"]) {
      const r = run(
        "backfill-candles.mts",
        [`--db=${db}`],
        NOWHERE("neelkanth_paper"),
      );
      // Past the guard: it stops on the first missing argument instead.
      expect(r.status).toBe(1);
      expect(r.stderr).not.toMatch(/refusing/);
      expect(r.stderr).toMatch(/--from=<value> is required/);
    }
  });
});

describe("validation.mts refuses on every command, reads too (19.3)", () => {
  for (const command of ["list", "verdict", "declare", "walk-forward"])
    it(`refuses ${command} against a trading database, in one line`, () => {
      const r = run(
        "validation.mts",
        [command, "--db=neelkanth_paper"],
        NOWHERE("neelkanth_research"),
      );
      expect(r.status).toBe(1);
      expect(r.stderr.trim()).toMatch(
        new RegExp(`^refused: ${REFUSED("neelkanth_paper").source}$`),
      );
    });

  it("refuses the one MONGO_URI names when --db is absent", () => {
    const r = run("validation.mts", ["list"], NOWHERE("neelkanth"));
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(REFUSED("neelkanth"));
  });

  it("lets the research database through", () => {
    const r = run(
      "validation.mts",
      ["list", "--db=neelkanth_research"],
      NOWHERE("neelkanth"),
    );
    expect(r.status).not.toBe(0);
    expect(r.stderr).not.toMatch(/refusing/);
  });
});

/**
 * Task 17.6 (design §6.1 D7): setup odds reads the research dataset and
 * keeps its runs beside the other experiments — never in a trading database.
 */
describe("odds.mts refuses a database it must not touch (17.6)", () => {
  const SETUP_REFUSED = (db: string) =>
    new RegExp(
      `refusing "${db}": setup odds reads and writes only neelkanth_research or a scratch neelkanth_it_\\*/neelkanth_ci_\\* database`,
    );

  it("refuses one named by --db, before connecting", () => {
    const r = run(
      "odds.mts",
      ["--db=neelkanth_paper"],
      NOWHERE("neelkanth_research"),
    );
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(SETUP_REFUSED("neelkanth_paper"));
  });

  it("refuses the one MONGO_URI names when --db is absent, dry run or not", () => {
    for (const db of ["neelkanth", "neelkanth_live", "neelkanth_paper"]) {
      const r = run("odds.mts", ["--dry-run"], NOWHERE(db));
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(SETUP_REFUSED(db));
    }
  });

  it("lets the research and scratch databases through", () => {
    for (const db of ["neelkanth_research", "neelkanth_it_odds"]) {
      const r = run("odds.mts", [`--db=${db}`], NOWHERE("neelkanth"));
      // Past the guard: it fails later, on a missing argument or the
      // connection, but never with a refusal.
      expect(r.status).not.toBe(0);
      expect(r.stderr).not.toMatch(/refusing/);
    }
  });
});

/**
 * Task 18.5 (design §7.1 D8): the scan reads the research dataset's daily
 * bars and keeps its runs beside the other experiments — never in a trading
 * database.
 */
describe("scan.mts refuses a database it must not touch (18.5)", () => {
  const SCAN_REFUSED = (db: string) =>
    new RegExp(
      `refusing "${db}": the scan reads and writes only neelkanth_research or a scratch neelkanth_it_\\*/neelkanth_ci_\\* database`,
    );

  it("refuses one named by --db, before connecting", () => {
    const r = run(
      "scan.mts",
      ["--db=neelkanth_paper", "--date=2026-11-17"],
      NOWHERE("neelkanth_research"),
    );
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(SCAN_REFUSED("neelkanth_paper"));
  });

  it("refuses the one MONGO_URI names when --db is absent, dry run or not", () => {
    for (const db of ["neelkanth", "neelkanth_live", "neelkanth_paper"]) {
      const r = run("scan.mts", ["--dry-run"], NOWHERE(db));
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(SCAN_REFUSED(db));
    }
  });

  it("lets the research and scratch databases through", () => {
    for (const db of ["neelkanth_research", "neelkanth_it_scan"]) {
      // No --date: past the guard it fails on the missing argument, before
      // fetching anything, but never with a refusal.
      const r = run("scan.mts", [`--db=${db}`], NOWHERE("neelkanth"));
      expect(r.status).not.toBe(0);
      expect(r.stderr).not.toMatch(/refusing/);
    }
  });
});

/**
 * Task 17.10: the blind walk reads the research dataset and keeps nothing —
 * so, like setup odds, it never reads a trading database.
 */
describe("blind-walk.mts refuses a database it must not touch (17.10)", () => {
  const WALK_REFUSED = (db: string) =>
    new RegExp(
      `refusing "${db}": the blind walk reads only neelkanth_research or a scratch neelkanth_it_\\*/neelkanth_ci_\\* database`,
    );

  it("refuses one named by --db, before connecting", () => {
    const r = run(
      "blind-walk.mts",
      ["--db=neelkanth_paper", "--date=2026-12-07"],
      NOWHERE("neelkanth_research"),
    );
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(WALK_REFUSED("neelkanth_paper"));
  });

  it("refuses the one MONGO_URI names when --db is absent", () => {
    for (const db of ["neelkanth", "neelkanth_live", "neelkanth_paper"]) {
      const r = run("blind-walk.mts", ["--date=2026-12-07"], NOWHERE(db));
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(WALK_REFUSED(db));
    }
  });

  it("lets the research and scratch databases through", () => {
    for (const db of ["neelkanth_research", "neelkanth_it_walk"]) {
      const r = run(
        "blind-walk.mts",
        [`--db=${db}`, "--date=2026-12-07"],
        NOWHERE("neelkanth"),
      );
      // Past the guard: it fails later, on a missing argument or the
      // connection, but never with a refusal.
      expect(r.status).not.toBe(0);
      expect(r.stderr).not.toMatch(/refusing/);
    }
  });
});

/**
 * Task 17.11: the virtual book reads the research dataset and keeps its
 * ledger beside it — never in a trading database. It reads the FYERS token
 * where the dashboard stored it, as the backfill does, and nothing else there.
 */
describe("virtual-book.mts refuses a database it must not touch (17.11)", () => {
  const BOOK_REFUSED = (db: string) =>
    new RegExp(
      `refusing "${db}": the virtual book reads and writes only neelkanth_research or a scratch neelkanth_it_\\*/neelkanth_ci_\\* database`,
    );

  it("refuses one named by --db, before connecting", () => {
    const r = run(
      "virtual-book.mts",
      ["day", "--db=neelkanth_paper", "--date=2026-12-07"],
      NOWHERE("neelkanth_research"),
    );
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(BOOK_REFUSED("neelkanth_paper"));
  });

  it("refuses the one MONGO_URI names when --db is absent, on every command", () => {
    for (const db of ["neelkanth", "neelkanth_live", "neelkanth_paper"])
      for (const command of [
        "day",
        "live",
        "report",
        "status",
        "compare",
        "signals",
      ]) {
        const r = run("virtual-book.mts", [command], NOWHERE(db));
        expect(r.status).toBe(1);
        expect(r.stderr).toMatch(BOOK_REFUSED(db));
      }
    // Eighteen processes, each one loading the script: past the 5 s default.
  }, 60_000);

  it("refuses a candle size it has no book for, and the check off 5 minutes, before connecting (17.15)", () => {
    const odd = run(
      "virtual-book.mts",
      ["day", "--date=2026-12-07", "--interval=2m"],
      NOWHERE("neelkanth_research"),
    );
    expect(odd.status).toBe(1);
    expect(odd.stderr).toMatch(/--interval is 1m, 3m, 5m or 60m; got "2m"/);
    const check = run(
      "virtual-book.mts",
      ["check", "--interval=60m"],
      NOWHERE("neelkanth_research"),
    );
    expect(check.status).toBe(1);
    expect(check.stderr).toMatch(/check runs on 5-minute candles only/);
    const signals = run(
      "virtual-book.mts",
      ["signals", "--date=2026-12-07", "--interval=3m"],
      NOWHERE("neelkanth_research"),
    );
    expect(signals.status).toBe(1);
    expect(signals.stderr).toMatch(/signals runs on 5-minute candles only/);
  }, 30_000);

  it("lets the research and scratch databases through", () => {
    for (const db of ["neelkanth_research", "neelkanth_it_book"]) {
      // No --date: past the guard it fails on the missing argument, before
      // connecting, but never with a refusal.
      const r = run(
        "virtual-book.mts",
        ["day", `--db=${db}`],
        NOWHERE("neelkanth"),
      );
      expect(r.status).not.toBe(0);
      expect(r.stderr).not.toMatch(/refusing/);
    }
  });
});

/** Task 17.19: predictions read the research dataset, and no other. */
describe("predict.mts refuses a database it must not touch (17.19)", () => {
  it("refuses one named by --db, before connecting", () => {
    const r = run(
      "predict.mts",
      ["walk-forward", "--db=neelkanth_paper"],
      NOWHERE("neelkanth_research"),
    );
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(REFUSED("neelkanth_paper"));
  });

  it("refuses the one MONGO_URI names when --db is absent, on every command", () => {
    for (const db of ["neelkanth", "neelkanth_live", "neelkanth_paper"])
      for (const command of ["walk-forward", "day", "record"]) {
        const r = run("predict.mts", [command], NOWHERE(db));
        expect(r.status).toBe(1);
        expect(r.stderr).toMatch(REFUSED(db));
      }
  }, 60_000);

  it("refuses a command or a day it cannot answer, before connecting", () => {
    for (const [args, why] of [
      [[], /the command is walk-forward, day or record; got ""/],
      [["trade"], /the command is walk-forward, day or record; got "trade"/],
      [["day"], /--date is an IST date, YYYY-MM-DD; got "nothing"/],
      [["day", "--date=2026-02-30"], /got "2026-02-30"/],
      [["day", "--date=2099-01-01"], /2099-01-01 has not happened yet/],
    ] as const) {
      const r = run("predict.mts", [...args], NOWHERE("neelkanth_research"));
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(why);
    }
  }, 60_000);

  it("lets the research and scratch databases through", () => {
    for (const db of ["neelkanth_research", "neelkanth_it_predict"]) {
      const r = run(
        "predict.mts",
        ["walk-forward", `--db=${db}`],
        NOWHERE("neelkanth"),
      );
      expect(r.status).not.toBe(0);
      expect(r.stderr).not.toMatch(/refusing/);
    }
  }, 30_000);
});

describe("zone-lab.mts refuses a database it must not touch (17.21)", () => {
  it("refuses one named by --db, and the one MONGO_URI names without it", () => {
    for (const [args, uri] of [
      [["--db=neelkanth_paper"], NOWHERE("neelkanth_research")],
      [[], NOWHERE("neelkanth_paper")],
    ] as const) {
      const r = run("zone-lab.mts", [...args], uri);
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(REFUSED("neelkanth_paper"));
    }
  }, 30_000);

  it("refuses a date that is not one, before connecting", () => {
    const r = run(
      "zone-lab.mts",
      ["--before=2026-02-30"],
      NOWHERE("neelkanth_research"),
    );
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/got "2026-02-30"/);
  }, 30_000);

  it("lets the research and scratch databases through", () => {
    for (const db of ["neelkanth_research", "neelkanth_it_zones"]) {
      const r = run("zone-lab.mts", [`--db=${db}`], NOWHERE("neelkanth"));
      expect(r.status).not.toBe(0);
      expect(r.stderr).not.toMatch(/refusing/);
    }
  }, 30_000);
});
