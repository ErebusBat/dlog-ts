import { afterAll, expect, test } from "bun:test";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createDefaultCliDependencies, runCli } from "./cli.js";
import { ConfigurationLoader } from "./configuration.js";

const start = new Date(2026, 11, 22, 10, 30);
const bearer = "stx_i_fixture-only";
const cleanup: (() => Promise<void>)[] = [];
afterAll(async () => {
  await Promise.all(cleanup.map((close) => close()));
});

type Step = () => void | Promise<void>;

async function fixture(statuses: number[] = []) {
  const root = await mkdtemp(join(tmpdir(), "dlog-stream-"));
  const note = join(root, "2026-12-22.md");
  const token = join(root, "token");
  const config = join(root, "config.toml");
  const state = join(root, "dlog", "stream.sqlite");
  await writeFile(token, bearer + "\n", { mode: 0o600 });
  await writeFile(
    config,
    `schema = "dlog-config/v1"
vault_roots = [${JSON.stringify(root)}]
daily_path = "%Y-%m-%d.md"
entry_prefix = "- *%H:%M* - "
[tail]
truncate = true
width = 5
`,
  );
  const requests: {
    method: string;
    path: string;
    authorization: string | null;
    type: string | null;
    body: string;
  }[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      requests.push({
        method: request.method,
        path: new URL(request.url).pathname,
        authorization: request.headers.get("authorization"),
        type: request.headers.get("content-type"),
        body: await request.text(),
      });
      return new Response("private response " + bearer, {
        status: statuses.shift() ?? 200,
        headers: { Location: "/redirect" },
      });
    },
  });
  cleanup.push(async () => {
    await server.stop(true);
    await rm(root, { recursive: true, force: true });
  });
  const env: Record<string, string> = {
    DLOG_CONFIG: config,
    XDG_STATE_HOME: root,
    UD_INTAKE_TOKEN_FILE: token,
    UD_INTAKE_URL: new URL("/intake/v1/publish", server.url).href,
  };
  const time = { now: start, elapsed: 0 };
  const sleeps: number[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const defaults = createDefaultCliDependencies();
  const run = (args: string[], ...steps: Step[]) => {
    let watching = true;
    const io = defaults.io;
    io.writeError = (msg) => stderr.push(msg);
    io.writeOutput = (msg) => stdout.push(msg);
    return runCli("dlog", ["stream", ...args], {
      ...defaults,
      io,
      cwd: root,
      environment: env,
      configurationLoader: new ConfigurationLoader({
        environment: { cwd: root, homeDirectory: root, variables: env },
      }),
      logger: { log: (msg) => stderr.push(msg) },
      clock: {
        now: () => time.now,
        monotonicSeconds: () => time.elapsed,
        sleep: async (seconds) => {
          sleeps.push(seconds);
          time.elapsed += seconds;
          time.now = new Date(time.now.getTime() + seconds * 1000);
          const step = steps.shift();
          if (step) await step();
          else watching = false;
        },
      },
      keepWatching: () => watching,
    });
  };
  const bodies = (): unknown[] => requests.map((req) => JSON.parse(req.body));
  const write = (text: string) => writeFile(note, "# Log\n" + text + "\n");
  return {
    run,
    stdout,
    stderr,
    time,
    sleeps,
    env,
    requests,
    bodies,
    write,
    note,
    root,
    token,
    state,
  };
}

function plain(text: string) {
  return { parts: [{ text }] };
}

function expected(
  revisionOffset: number,
  lines: unknown[],
  append = false,
  document = "2026-12-22",
) {
  const revision = start.getTime() + revisionOffset;
  const common = {
    attributes: { id: "dlog" },
    observed_at: expect.any(String),
  };
  const snapshot = {
    ...common,
    kind: "collection",
    type: "text-log",
    values: { document, revision, lines },
  };
  const event = {
    ...common,
    kind: "event",
    type: "text-line",
    values: { document, revision, line: lines.at(-1) },
  };
  return {
    collector: "dlog",
    plugin: "dlog",
    id: "dlog-" + revision,
    lines: append ? [snapshot, event] : [snapshot],
  };
}

test("STREAM-01 sends visible untruncated log parts privately and preserves the note", async () => {
  const f = await fixture();
  const note =
    "private preface\n# Log\n\n - *09:18* - [[secret|Read]] [this](https://hidden/(uri)) **now**\n\x1b[31mHello\x1b[0m\n## Private\nhidden\n";
  await writeFile(f.note, note);
  expect(await f.run(["--once", "--collector", "laptop"])).toBe(0);
  expect(f.requests).toEqual([
    {
      method: "POST",
      path: "/intake/v1/publish",
      type: "application/json",
      authorization: "Bearer " + bearer,
      body: expect.any(String),
    },
  ]);
  expect(f.bodies()).toEqual([
    {
      ...expected(0, [
        {
          parts: [
            { text: "-", role: "list_marker" },
            { text: " " },
            { text: "09:18", role: "timestamp" },
            { text: " " },
            { text: "-", role: "entry_separator" },
            { text: " " },
            { text: "Read", role: "wiki_link" },
            { text: " " },
            { text: "this", role: "external_link" },
            { text: " " },
            { text: "now", role: "strong" },
          ],
        },
        plain("Hello"),
      ]),
      collector: "laptop",
    },
  ]);
  expect(f.requests[0]?.body).toContain(start.toISOString());
  expect(await readFile(f.note, "utf8")).toBe(note);
  const saved = await readFile(f.state);
  for (const value of [bearer, "Hello", "secret"])
    expect(saved.includes(value)).toBe(false);
  expect(f.stdout).toEqual([]);
  expect(f.stderr).toEqual([]);
  expect(f.sleeps).toEqual([]);
});

test("STREAM-02 only a single same-day append adds an Event, including a repeated row", async () => {
  const f = await fixture();
  await f.write("[A](hidden)");
  const a = { parts: [{ text: "A", role: "external_link" }] };
  const b = plain("B");
  expect(
    await f.run(
      [],
      () => f.write("[A](different)\n# Notes\nignored"),
      () => f.write("[A](hidden)\n[A](hidden)"),
      () => f.write("[A](hidden)\nB"),
      () => f.write("B\n[A](hidden)"),
      () => f.write("B\n[A](hidden)\nB\nB"),
      () => f.write("B"),
      () => f.write(""),
    ),
  ).toBe(0);
  expect(f.bodies()).toEqual([
    expected(0, [a]),
    expected(1, [a, a], true),
    expected(2, [a, b]),
    expected(3, [b, a]),
    expected(4, [b, a, b, b]),
    expected(5, [b]),
    expected(6, []),
  ]);
});

test("STREAM-03 missing sections wait, idle refresh repeats the snapshot, and midnight replaces it", async () => {
  const f = await fixture();
  expect(await f.run(["--once"])).toBe(1);
  expect(
    await f.run(
      [],
      () => writeFile(f.note, "# Notes\nprivate"),
      () => f.write("A"),
      () => f.write("A\nB"),
      () => {
        f.time.elapsed += 28;
      },
      () => {},
      () => {
        f.time.now = new Date(2026, 11, 23, 0, 1);
      },
      () => writeFile(join(f.root, "2026-12-23.md"), "# Log\nA\nB\nC"),
    ),
  ).toBe(0);
  const a = plain("A"),
    b = plain("B");
  expect(f.bodies()).toEqual([
    expected(2000, [a]),
    expected(2001, [a, b], true),
    expected(2001, [a, b]),
    expected(2002, [a, b, plain("C")], false, "2026-12-23"),
  ]);
  expect(f.stderr.filter((msg) => msg.includes("Waiting"))).toHaveLength(2);
});

test("STREAM-04 uncertain delivery retries identical bytes before reading the next edit", async () => {
  const f = await fixture([200, 503, 429, 200, 200]);
  await f.write("A");
  expect(
    await f.run(
      [],
      () => f.write("A\nB"),
      () => f.write("corrected"),
      () => {},
      () => {},
    ),
  ).toBe(0);
  expect(f.sleeps).toEqual([1, 1, 2, 1, 1]);
  expect(f.requests[1]?.body).toBe(f.requests[2]?.body);
  expect(f.requests[1]?.body).toBe(f.requests[3]?.body);
  expect(f.bodies()[1]).toEqual(expected(1, [plain("A"), plain("B")], true));
  expect(f.bodies()[4]).toEqual(expected(2, [plain("corrected")]));
  expect(f.stderr.join(" ")).not.toContain(bearer);
});

test("STREAM-04b backoff is bounded and stopping a retry releases the writer", async () => {
  const f = await fixture(Array(8).fill(503));
  await f.write("A");
  expect(await f.run([], ...Array.from({ length: 7 }, () => () => {}))).toBe(0);
  expect(f.sleeps).toEqual([1, 2, 4, 8, 16, 30, 30, 30]);
  expect(await f.run(["--once"])).toBe(0);
  expect(new Set(f.requests.map((r) => r.body)).size).toBe(1);
  expect(
    f.stderr.filter((message) => message.includes("resumed")),
  ).toHaveLength(0);
});

test("STREAM-05 restarts keep the reserved revision even after unconfirmed delivery", async () => {
  const f = await fixture([503, 200, 200]);
  await f.write("A");
  expect(await f.run(["--once"])).toBe(1);
  f.time.now = new Date(start.getTime() + 60_000);
  expect(await f.run(["--once"])).toBe(0);
  expect(f.requests[0]?.body).toBe(f.requests[1]?.body);
  await f.write("A\nB");
  expect(await f.run(["--once"])).toBe(0);
  expect(f.bodies()[2]).toEqual(expected(1, [plain("A"), plain("B")]));
  await writeFile(f.state, "invalid");
  expect(await f.run(["--once"])).toBe(1);
  expect(f.requests).toHaveLength(3);
});

test("STREAM-06 a second local publisher cannot reserve a conflicting revision", async () => {
  const f = await fixture();
  await f.write("A");
  expect(
    await f.run([], async () => {
      await f.write("B");
      expect(await f.run(["--once"])).toBe(1);
    }),
  ).toBe(0);
  expect(f.stderr.join(" ")).toContain("Another dlog stream");
  expect(f.bodies()).toEqual([
    expected(0, [plain("A")]),
    expected(1, [plain("B")]),
  ]);
});

test("STREAM-07 help works without secrets, invalid inputs and exposed tokens never post", async () => {
  const f = await fixture();
  await f.write("A");
  const url = f.env["UD_INTAKE_URL"]!;
  delete f.env["UD_INTAKE_URL"];
  expect(await f.run(["--help"])).toBe(0);
  expect(f.stdout.join("")).toContain("--once");
  expect(await f.run([])).toBe(1);
  for (const args of [
    ["--token", bearer],
    ["--collector", "bad/name"],
    ["--intake-url", "http://example.invalid"],
    ["--intake-url", "https://secret@example.invalid"],
    ["--intake-url", "invalid"],
  ]) {
    expect(await f.run(["--intake-url", url, ...args])).toBe(1);
  }
  await chmod(f.token, 0o644);
  expect(await f.run(["--intake-url", url])).toBe(1);
  await chmod(f.token, 0o600);
  await writeFile(f.token, bearer + "\nother");
  expect(await f.run(["--intake-url", url])).toBe(1);
  expect(f.requests).toHaveLength(0);
  expect(f.stderr.join(" ")).not.toContain(bearer);
});

test("STREAM-08 redirects, malformed submissions and denied grants stop without leaking content", async () => {
  const statuses = [302, 400, 401, 403];
  const f = await fixture([...statuses]);
  await f.write("private note");
  for (const status of statuses) {
    expect(await f.run([])).toBe(1);
    expect(f.stderr.at(-1)).toContain("HTTP " + status);
  }
  expect(f.requests).toHaveLength(4);
  expect(f.sleeps).toEqual([]);
  expect(f.stderr.join(" ")).not.toMatch(/private|stx_i_/);
});
