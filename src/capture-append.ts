import { z } from "zod";

import {
  ConfigurationLoader,
  dailyDocumentPath,
  entryPrefix,
  type ConfigurationEnvironment,
} from "./configuration.js";
import { DailyDocumentWriter } from "./daily-document.js";
import { DlogError } from "./dlog-error.js";
import { EntryProcessor } from "./entry-processor.js";
import { ExternalToolRunner, PluginExecutor } from "./external-tools.js";

const MAX_LINE_BYTES = 16_384;
const BLANK =
  /^[\u0009-\u000d\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]*$/u;
const captureInputSchema = z.strictObject({
  line: z
    .string()
    .refine(
      (line) =>
        !BLANK.test(line) &&
        !/[\uD800-\uDFFF\r\n\u0085\u2028\u2029]/u.test(line) &&
        Buffer.byteLength(line, "utf8") <= MAX_LINE_BYTES,
      "Invalid capture line",
    ),
  capturedAt: z
    .string()
    .refine(validTimestamp, "Invalid capture timestamp")
    .optional(),
});

export type CaptureAppendInput = z.input<typeof captureInputSchema>;

export interface CaptureAppenderOptions {
  readonly environment: ConfigurationEnvironment;
  readonly now: () => Date;
}

/** Structured capture owner; no CLI I/O, shell invocation, server state or ID ledger. */
export class CaptureAppender {
  readonly #options: CaptureAppenderOptions;
  readonly #loader: ConfigurationLoader;
  readonly #writer = new DailyDocumentWriter();

  public constructor(options: CaptureAppenderOptions) {
    this.#options = options;
    this.#loader = new ConfigurationLoader({
      environment: options.environment,
    });
  }

  /** Validate mounted configuration and vault discovery before accepting requests. */
  public async checkConfiguration(): Promise<void> {
    await this.#loader.load();
  }

  public async append(input: CaptureAppendInput): Promise<void> {
    const result = captureInputSchema.safeParse(input);
    if (!result.success)
      throw new DlogError("Invalid structured capture input");
    const { line, capturedAt } = result.data;
    const timestamp =
      capturedAt === undefined ? this.#options.now() : new Date(capturedAt);
    if (!Number.isFinite(timestamp.getTime()))
      throw new DlogError("Invalid capture clock");
    const configuration = await this.#loader.load();
    const tools = new ExternalToolRunner({
      cwd: this.#options.environment.cwd,
      environment: this.#options.environment.variables,
    });
    const processor = new EntryProcessor(
      configuration.rules,
      new PluginExecutor(configuration.plugins, tools),
    );
    const processed = await processor.process(line, {
      now: timestamp,
      explicitTimestamp: timestamp,
      timestampMode: "literal",
      entryPrefix: (text, time) => entryPrefix(configuration, text, time),
    });
    if (processed.entryText.trim().length === 0)
      throw new DlogError("Capture became blank after processing");
    await this.#writer.append(
      dailyDocumentPath(configuration, processed.timestamp),
      processed.renderedEntry,
    );
  }
}

function validTimestamp(value: string): boolean {
  const match =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-]\d{2}:\d{2})$/.exec(
      value,
    );
  if (match === null) return false;
  const offset = match[7];
  if (offset === undefined) return false;
  const year = Number(match[1]),
    month = Number(match[2]),
    day = Number(match[3]);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const monthDays = [
    31,
    leap ? 29 : 28,
    31,
    30,
    31,
    30,
    31,
    31,
    30,
    31,
    30,
    31,
  ][month - 1];
  return (
    year >= 1 &&
    monthDays !== undefined &&
    day >= 1 &&
    day <= monthDays &&
    Number(match[4]) < 24 &&
    Number(match[5]) < 60 &&
    Number(match[6]) < 60 &&
    (offset === "Z" ||
      (Number(offset.slice(1, 3)) < 24 && Number(offset.slice(4)) < 60))
  );
}
