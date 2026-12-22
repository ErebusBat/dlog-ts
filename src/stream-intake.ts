import { constants } from "node:fs";
import { open } from "node:fs/promises";

import { DlogError } from "./dlog-error.js";
import type { OperationalLogger, WatchClock } from "./fixup-watcher.js";

const TIMEOUT_MS = 15_000;
const MAX_RETRY_SECONDS = 30;

interface DeliveryContext {
  readonly clock: WatchClock;
  readonly logger: OperationalLogger;
  readonly keepWatching: () => boolean;
}

function endpoint(value: string): URL {
  const url = URL.parse(value);
  if (url === null || url.username || url.password || url.hash || url.search) {
    throw new DlogError(
      "Supply a complete Intake publish URL without credentials, query or fragment",
    );
  }
  const loopback = ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    throw new DlogError("Intake requires HTTPS except on loopback");
  }
  return url;
}

async function readBearer(path: string): Promise<string> {
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const stat = await file.stat();
      if (stat.isFile() && (stat.mode & 0o077) === 0) {
        const token = (await file.readFile("utf8")).trim();
        if (/^stx_i_[A-Za-z0-9_-]+$/.test(token)) return token;
      }
    } finally {
      await file.close();
    }
  } catch {
    // File errors can contain private paths.
  }
  throw new DlogError(
    "Expected one Intake bearer in a readable private token file (chmod 600)",
  );
}

export class StreamIntake {
  private constructor(
    private readonly url: URL,
    private readonly bearer: string,
  ) {}

  public static async fromTokenFile(
    url: string,
    tokenFile: string,
  ): Promise<StreamIntake> {
    return new StreamIntake(endpoint(url), await readBearer(tokenFile));
  }

  public async send(
    body: string,
    once: boolean,
    { clock, logger, keepWatching }: DeliveryContext,
  ): Promise<"confirmed" | "stopped"> {
    let delay = 1;
    for (;;) {
      const status = await this.post(body);
      if (status === 200) {
        if (delay > 1) logger.log("Intake delivery resumed");
        return "confirmed";
      }
      const problem =
        status === null
          ? "Intake delivery unconfirmed"
          : `Intake returned HTTP ${status}`;
      if (status === 401) throw new DlogError(problem + ", check the token");
      if (status === 403)
        throw new DlogError(
          problem + ", check the collector and both log grants",
        );
      if (
        once ||
        (status !== null && status !== 408 && status !== 429 && status < 500)
      ) {
        throw new DlogError(problem);
      }
      if (delay === 1) logger.log(problem + ", retrying");
      await clock.sleep(delay);
      if (!keepWatching()) return "stopped";
      delay = Math.min(delay * 2, MAX_RETRY_SECONDS);
    }
  }

  private async post(body: string): Promise<number | null> {
    try {
      const response = await fetch(this.url, {
        method: "POST",
        headers: {
          Authorization: "Bearer " + this.bearer,
          "Content-Type": "application/json",
        },
        body,
        redirect: "manual",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      await response.body?.cancel();
      return response.status;
    } catch {
      // Never print the request, nested fetch errors or the response body.
      return null;
    }
  }
}
