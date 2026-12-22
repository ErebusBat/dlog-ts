import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import {
  isDeepStrictEqual,
  parseArgs,
  stripVTControlCharacters,
} from "node:util";
import strftime from "strftime";

import type { CommandIO } from "./command-io.js";
import {
  dailyDocumentPath,
  type ConfigurationLoader,
} from "./configuration.js";
import type { DailyDocumentReader } from "./daily-document.js";
import { DlogError } from "./dlog-error.js";
import type { OperationalLogger, WatchClock } from "./fixup-watcher.js";
import { logLineParts, type LogPart } from "./log-line.js";
import { StreamIntake } from "./stream-intake.js";
import { StreamState } from "./stream-state.js";

const POLL_SECONDS = 1;
const REFRESH_SECONDS = 30;

const HELP = `Usage: dlog stream [OPTIONS]

Send today's visible # Log section to Styx Intake and follow changes.
Only run one writer for text-log.dlog. All Browser Faces receive this text.

Options:
      --once              Send one snapshot and exit
      --intake-url URL    Full publish URL (UD_INTAKE_URL)
      --token-file FILE   Private bearer file (UD_INTAKE_TOKEN_FILE)
      --collector NAME    Collector assigned to the token (default dlog)
  -h, --help              Show this help
`;

interface StreamDependencies {
  readonly configurationLoader: ConfigurationLoader;
  readonly documentReader: DailyDocumentReader;
  readonly io: CommandIO;
  readonly clock: WatchClock;
  readonly logger: OperationalLogger;
  readonly keepWatching: () => boolean;
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  readonly cwd: string;
}

function options(args: readonly string[], env: Readonly<NodeJS.ProcessEnv>) {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...args],
      options: {
        help: { type: "boolean", short: "h" },
        once: { type: "boolean", default: false },
        "intake-url": { type: "string" },
        "token-file": { type: "string" },
        collector: { type: "string", default: "dlog" },
      },
    });
  } catch {
    throw new DlogError("Invalid stream options. See dlog stream --help");
  }
  const flags = parsed.values;
  if (flags.help) return "help";
  const url = flags["intake-url"] ?? env["UD_INTAKE_URL"];
  const tokenFile = flags["token-file"] ?? env["UD_INTAKE_TOKEN_FILE"];
  if (!url || !tokenFile)
    throw new DlogError(
      "Set UD_INTAKE_URL and UD_INTAKE_TOKEN_FILE or supply --intake-url and --token-file",
    );
  if (!/^[A-Za-z0-9@_-]+$/.test(flags.collector))
    throw new DlogError("Invalid Intake collector name");
  const stateHome = env["XDG_STATE_HOME"];
  return {
    url,
    tokenFile,
    collector: flags.collector,
    once: flags.once,
    stateHome:
      stateHome && isAbsolute(stateHome)
        ? stateHome
        : join(homedir(), ".local", "state"),
  };
}

interface DocumentView {
  readonly document: string;
  readonly lines: readonly { readonly parts: readonly LogPart[] }[];
}

function visibleLog(now: Date, source: readonly string[]): DocumentView {
  return {
    document: strftime("%Y-%m-%d", now),
    lines: source.map((line) => {
      const plain = stripVTControlCharacters(line).replace(/[\r\n\x1b]/g, "");
      const parts = logLineParts(plain).map((part) =>
        part.role === "message" ? { text: part.text } : part,
      );
      return { parts };
    }),
  };
}

function submission(
  collector: string,
  current: DocumentView,
  previous: DocumentView | undefined,
  revision: number,
  observed_at: string,
): string {
  const common = { attributes: { id: "dlog" }, observed_at };
  const version = { document: current.document, revision };
  const snapshot = {
    kind: "collection",
    type: "text-log",
    ...common,
    values: { ...version, lines: current.lines },
  };
  const last = current.lines.at(-1);
  const append =
    last &&
    previous?.document === current.document &&
    previous.lines.length + 1 === current.lines.length &&
    isDeepStrictEqual(previous.lines, current.lines.slice(0, -1));
  const lines = append
    ? [
        snapshot,
        {
          kind: "event",
          type: "text-line",
          ...common,
          values: { ...version, line: last },
        },
      ]
    : [snapshot];
  return JSON.stringify({
    collector,
    plugin: "dlog",
    id: "dlog-" + revision,
    lines,
  });
}

export async function runStream(
  args: readonly string[],
  dependencies: StreamDependencies,
): Promise<number> {
  const { clock, logger, keepWatching } = dependencies;
  const settings = options(args, dependencies.environment);
  if (settings === "help") {
    dependencies.io.writeOutput(HELP);
    return 0;
  }

  const intake = await StreamIntake.fromTokenFile(
    settings.url,
    resolve(dependencies.cwd, settings.tokenFile),
  );
  const config = await dependencies.configurationLoader.load();
  const state = await StreamState.open(settings.stateHome);
  try {
    let previous: DocumentView | undefined;
    let previousDigest: string | undefined;
    let refreshAt = 0;
    let waiting = false;
    do {
      const now = clock.now();
      const path = dailyDocumentPath(config, now);
      const source = await dependencies.documentReader
        .readLogSection(path)
        .catch(() => null);
      if (source === null) {
        if (settings.once)
          throw new DlogError("Cannot read today's # Log section");
        if (!waiting) logger.log("Waiting for today's # Log section");
        waiting = true;
      } else {
        const current = visibleLog(now, source);
        const digest = createHash("sha256")
          .update(JSON.stringify(current))
          .digest("hex");
        if (
          digest !== previousDigest ||
          waiting ||
          clock.monotonicSeconds() >= refreshAt
        ) {
          const { revision, observed_at } = state.reserve(digest, now);
          const body = submission(
            settings.collector,
            current,
            previous,
            revision,
            observed_at,
          );
          const delivery = await intake.send(body, settings.once, dependencies);
          if (delivery === "stopped") return 0;
          previous = current;
          previousDigest = digest;
          refreshAt = clock.monotonicSeconds() + REFRESH_SECONDS;
          if (waiting) logger.log("Daily log available");
          waiting = false;
        }
      }
      if (settings.once) return 0;
      await clock.sleep(POLL_SECONDS);
    } while (keepWatching());
    return 0;
  } finally {
    state.close();
  }
}
