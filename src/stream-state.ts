import { Database } from "bun:sqlite";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";

import { DlogError } from "./dlog-error.js";

const checkpointSchema = z.strictObject({
  revision: z.int().nonnegative().lt(9e15),
  digest: z.hash("sha256"),
  observed_at: z.iso.datetime(),
});

type Checkpoint = z.output<typeof checkpointSchema>;

export class StreamState {
  private constructor(
    private readonly db: Database,
    private checkpoint: Checkpoint | null,
  ) {}

  public static async open(stateHome: string): Promise<StreamState> {
    const directory = join(stateHome, "dlog");
    let db: Database | undefined;
    try {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      db = new Database(join(directory, "stream.sqlite"), { create: true });
      // Retain the writer lock across commits. The OS releases it on exit.
      db.run("PRAGMA locking_mode = EXCLUSIVE");
      db.run("BEGIN EXCLUSIVE");
      db.run(`CREATE TABLE IF NOT EXISTS checkpoint (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        revision INTEGER NOT NULL,
        digest TEXT NOT NULL,
        observed_at TEXT NOT NULL
      )`);
      db.run("COMMIT");
      const row = db
        .query(
          "SELECT revision, digest, observed_at FROM checkpoint WHERE id = 1",
        )
        .get();
      return new StreamState(db, checkpointSchema.nullable().parse(row));
    } catch (error) {
      db?.close();
      if (
        error instanceof Error &&
        "code" in error &&
        error.code === "SQLITE_BUSY"
      ) {
        throw new DlogError(
          "Another dlog stream is using this state directory",
        );
      }
      throw new DlogError("Cannot open or validate dlog stream state");
    }
  }

  // Commit before sending. A crash after delivery must never allow a different
  // document to reuse a revision that a Face may already have seen.
  public reserve(digest: string, now: Date): Checkpoint {
    if (this.checkpoint?.digest === digest) return this.checkpoint;

    const revision =
      this.checkpoint === null ? now.getTime() : this.checkpoint.revision + 1;
    const next = checkpointSchema.safeParse({
      revision,
      digest,
      observed_at: now.toISOString(),
    });
    if (!next.success)
      throw new DlogError("Invalid dlog stream revision or time");
    try {
      this.db.run(
        "INSERT OR REPLACE INTO checkpoint (id, revision, digest, observed_at) VALUES (1, ?, ?, ?)",
        [revision, digest, next.data.observed_at],
      );
    } catch {
      throw new DlogError("Cannot save dlog stream state");
    }
    this.checkpoint = next.data;
    return next.data;
  }

  public close(): void {
    this.db.close();
  }
}
