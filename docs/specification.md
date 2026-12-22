# dlog specification

## Purpose and compatibility target

This document specifies a portable reimplementation of **dlog**, a local command-line utility that turns one short text input into a formatted entry in today's existing daily-log document. It deliberately specifies behavior, data contracts, and operational semantics rather than an implementation language or configuration syntax.

The target is **observable compatibility** with the current program. When existing prose documentation, an assertion, and running behavior disagree, preserve the running behavior described here. In particular, retain the parser's normalizing and terminal-newline behavior rather than inferring a more conventional Markdown writer.

### Scope

A compatible implementation includes:

1. The interactive and argument-based append command.
2. Configuration discovery, the portable configuration model, substitutions, callbacks, and external-tool support.
3. The daily-document parser and normalizer.
4. The one-shot and watch-mode fixup command.
5. The read-only tail display command.
6. The supplied optional Spotify current-track utility and container deployment behavior.

It does **not** need to accept the current executable configuration-file syntax. Use a portable configuration representation appropriate to the target platform, but preserve the semantics and callback contracts below. A legacy configuration adapter is optional and outside this specification.

### TypeScript implementation profile

This repository implements scope items 1 through 5 and bundles a TypeScript
production container for the compiled CLI. It does not bundle the optional
Spotify helper, the legacy Ruby watcher image, direct clipboard integration,
or a legacy Ruby configuration adapter. Existing standalone helpers remain
usable through executable plugins.

The implementation uses versioned TOML configuration, strftime templates for
daily paths and entry prefixes, and explicit executable argument arrays. These
choices are normative for this repository where they differ from the portable
Ruby-derived contract below.

## Terminology

- **Entry text**: The user's text after timestamp-prefix extraction and substitutions, before the entry-prefix formatter runs.
- **Rendered entry**: The entry-prefix output concatenated with entry text. This is the string persisted in the log section.
- **Daily document**: An existing plain-text document selected by `dailyLogFinder` for a local calendar day.
- **Standard entry**: A line that matches `^(- \[ \] )?- \*\d\d:\d\d\* -\s`. The writer retains only standard entries in the target section.
- **Blank**: Empty or whitespace-only text.
- **Local time**: The machine's current local date, time, and time zone. The application has no clock or time-zone command-line setting.

## System boundary

```mermaid
flowchart LR
  U[User or launcher] --> C[Append command]
  C --> R[Configuration resolver]
  R --> P[Entry processor]
  P --> M[Markdown log normalizer]
  M --> D[Existing daily document]
  F[Fixup watcher] --> R
  F --> M
  T[Tail display] --> R
  T --> D
  P -. optional callback .-> X[External executable]
  S[Spotify helper] -. optional output .-> P
```

Only the explicit `stream` command sends log contents to Styx Intake. Other
commands run locally and may invoke configured external executables. The
application never creates daily documents.

## Public command contracts

The TypeScript CLI is one argv0-aware executable. `dlog` is a strict dispatcher
requiring `append`, `fixup`, `tail`, `stream`, `theme`, or `rules`. Symlinks named
`dlog-append`, `dlog-fixup`, and `dlog-tail` infer the corresponding subcommand.
`stream`, `theme` and `rules` have no executable aliases.

### Append command

Usage supports this option:

- `--no-write`: process and render a would-be append entry, but do not write to the daily document.

The invocation rules are:

1. With one or more words, join all words with single spaces to form the input.
2. With no words, write `Enter Log: ` to standard output, read one standard-input line, and trim it.
3. Locate and load configuration as described in [Configuration discovery](#configuration-discovery).
4. A blank input writes `No input, exiting` to standard error and exits with status `1`.
5. Process the input into a rendered entry.
6. If the rendered entry is blank, write `Entry was blank, exiting` to standard error and exit with status `2`.
7. Append and normalize today's daily document.
8. Write the rendered entry, without additional decoration, to standard output.

If `--no-write` is set, step 7 is skipped, and a warning is emitted to standard error before the rendered output.

The normal success path does not expose a separate success status; standard process status `0` is expected. Configuration, vault, document, and callback failures propagate as errors rather than being converted to structured CLI error messages.

There is no option to select another date. Appending always uses the local current day.

### Fixup command

The secondary command normalizes the `# Log` section without adding an entry. It has two modes:

- **once** (default): Wait for the initial file state to stabilize, run one fixup, emit logs, and exit.
- **loop**: Continue monitoring the selected daily document and fix it after each stabilized change.

Its options are:

| Option                                | Meaning                                                                      | Default / bounds                                                     |
| ------------------------------------- | ---------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `-w`, `--watch`                       | Select loop mode.                                                            | Default is once mode.                                                |
| `-s`, `--sleep SECONDS`               | Poll interval in loop mode.                                                  | `5`; clamp to 1–3600 seconds.                                        |
| `-d`, `--delay SECONDS`               | Delay after a stabilized change before fixup.                                | `0` even after `--watch` selects loop mode; clamp to 0–3600 seconds. |
| `--log-no-change SECONDS`             | Minimum interval between no-change messages.                                 | `60`; negative values suppress those messages indefinitely.          |
| `--cache-config`, `--no-cache-config` | Reuse configuration within a local calendar day or reload it on each access. | Cache enabled.                                                       |

Use a monotonic clock for polling, throttling, and watchdog timers. Operational log messages go to standard error and begin with the local date-time in brackets.

### Tail command

The tail command is a read-only display command. It locates and loads
configuration, resolves the selected day's daily document, extracts the
`# Log` section, and writes a formatted rendering to standard output. It never
modifies the document.

1. Locate and load configuration as described in [Configuration discovery](#configuration-discovery) and resolve the selected day's daily document. With no date argument or `-w` option, the selected day is today. With `-w`, select the previous weekday: Friday from Saturday, Sunday, or Monday; otherwise, the preceding calendar day.
2. Extract the section using the same rules as the writer's [Section selection](#section-selection): the first line whose trimmed value is exactly `# Log`, the range up to the next heading or end of file, every line trimmed, blank lines discarded. A missing `# Log` header or a missing initial document is an error, exactly as for append.
3. Write the selected date as `YYYY-MM-DD-Day`, where `Day` is the three-letter English weekday name. Write the rendered heading line next, then one rendered line per extracted section line, in document order. Every written line, including the last, ends with a newline.
4. Without `-f` or `--follow`, exit with status `0` after the initial rendering.
5. With `-f` or `--follow`, clear the terminal with `ESC[2JESC[H` before the initial rendering, then poll the complete selected file every second. When its bytes change, clear the terminal again and redraw the complete rendering. Continue until interrupted.
6. In interactive follow mode, read raw terminal keys without requiring Enter. A lowercase `r` reloads configuration and theme and forces a complete clear-and-redraw on the next poll, even when the selected document's bytes are unchanged. Other keys have no effect. Non-interactive and piped runs retain the ordinary polling behavior and do not install keyboard input handling.
7. A followed default-today selection follows the local calendar day. After midnight, resolve the new day's path on every poll. If that document does not yet exist, emit no output or error and retain the previous display. Switch and redraw only after the new document exists. Explicit date arguments and `-w` remain fixed to the day selected at startup.

Tail displays everything in the section. It does not apply the writer's standard-entry filter, sort, split, or duplicate removal; those are write-time normalizations, not display rules.

#### Rendering rules

The renderer assigns semantic roles independently of Markdown delimiters:

| Role              | Content                                                |
| ----------------- | ------------------------------------------------------ |
| `date`            | The leading `YYYY-MM-DD-Day` line.                     |
| `heading`         | The generated `Log` heading only.                      |
| `list_marker`     | A leading `-`, `+`, or `*` followed by whitespace.     |
| `timestamp`       | A strict 24-hour `HH:MM` in a canonical timed entry.   |
| `entry_separator` | The hyphen following a canonical timestamp.            |
| `message`         | Ordinary entry text.                                   |
| `strong`          | Display text from `**text**`.                          |
| `emphasis`        | Display text from `*text*` or `_text_`.                |
| `inline_code`     | Display text from `` `text` ``.                        |
| `wiki_link`       | Display text from `[[page]]` or `[[page\|display]]`.   |
| `external_link`   | Display text from `[text](url)`; the URL is not shown. |

A canonical timed entry is an unordered marker followed by whitespace,
`*HH:MM*`, whitespace, a hyphen, whitespace, and message text. Hours must be
`00`–`23` and minutes `00`–`59`. Any unordered marker is styled even when the
rest of the line is not canonical. Only the marker and separator characters,
not surrounding whitespace, receive their respective roles.

Parsing precedence is links first, then inline code, bold, then italic.
External-link destinations consume balanced parentheses, ignoring backslash-escaped
characters when counting delimiters. The entire destination is hidden, including
any nested link text; an unmatched outer parenthesis leaves the link literal.
Unmatched or unterminated markers render literally. Markup inside link display
text and inline code is not further parsed. Inline roles compose with `message`:
modifiers accumulate and an inline foreground or background replaces the
message color.

#### Color policy

The command accepts these options:

| Option           | Meaning                                                         | Default |
| ---------------- | --------------------------------------------------------------- | ------- |
| `-w`             | Select the previous weekday; excludes DATE.                      | Off     |
| `-f`, `--follow` | Clear before drawing and redraw when the selected file changes; interactive lowercase `r` reloads configuration and theme and forces a redraw. | Off     |
| `-t`, `--truncate` | Truncate lines wider than the available display width.        | Off     |
| `--no-truncate`  | Disable truncation.                                              | N/A     |
| `--width COLUMNS` | Truncate at `COLUMNS` display columns (implies `--truncate`).   | N/A     |
| `--color WHEN`   | `auto`, `always`, or `never`.                                   | `auto`  |

`--width` and `--truncate` only apply to the displayed lines and do not alter any
stored document bytes. `--truncate` requires a measurable display width from a
terminal (`io.outputColumns`), the `COLUMNS` environment variable, or `--width`;
if no width is measurable, tail exits with a hard error. `--width` values are
positive integers and override all configuration width. The last matching truncation
option wins in command order.

The current line width calculation treats ANSI escape sequences as not consuming
display columns, uses tab stops, and treats wide-codepoint clusters as width `2`.
Any truncated styled line appends `…` and then closes all composed style state
with `ESC[0m`.

#### Date argument

The command accepts one optional positional date argument selecting the day, defaulting to today. A token matching `^-\d+$` is always the date, never an option; `--` ends option parsing. A second positional argument is an error. The `-w` option and a date argument are mutually exclusive. The argument is resolved in local time against the following forms, tried in order; the first syntactic match wins:

| Form         | Meaning                                                                                                 |
| ------------ | ------------------------------------------------------------------------------------------------------- |
| `-<digits>`  | That many days before today. `-0` is today; there is no upper bound.                                    |
| Weekday      | `Mon`–`Sun` or `Monday`–`Sunday`, case-insensitive; the most recent such day, including today.          |
| 1–2 digits   | Day of the current month and year.                                                                      |
| 4 digits     | `MMDD` in the current year.                                                                             |
| `YYYY-MM-DD` | Calendar date at local midnight, never UTC-shifted.                                                     |
| `MM/DD/YYYY` | US-order calendar date at local midnight.                                                               |
| Month name   | Full or three-letter English month, day, and year, with optional comma: `August 9 2026`, `Aug 9, 2026`. |

A syntactic match that is semantically invalid — `31` in a 30-day month, `0230`, `2025` as `MMDD` (month 20) — is an error and never falls through to a later form. An argument matching no form is an error naming the unparseable input. A valid date whose daily document does not exist fails exactly as the append command's missing document does.

### Stream command

`dlog stream` is a read-only watcher. `--once` makes one snapshot attempt
and exits with status 0 on HTTP 200 or 1 on failure. `--help` requires no
configuration. Otherwise the command loads the usual document configuration,
Intake destination and token once at startup.

1. Use `--intake-url` and `--token-file` in preference to `UD_INTAKE_URL`
   and `UD_INTAKE_TOKEN_FILE`. Require HTTPS except on loopback. Reject
   credentials, queries and fragments. Read one `stx_i_` bearer from a
   regular file with no group or other access. Never follow redirects.
2. Read today's first `# Log` as for tail, in local time, once each second.
   Wait for a readable section at startup, after midnight and through file
   replacement. Send nothing while waiting. An empty section is valid.
   Use the visible parts from [tail rendering](#rendering-rules), preserving
   spacing and repeated rows. Omit the generated header, ANSI escapes,
   truncation, theme data and hidden link destinations. Plain text has no role.
3. POST JSON with bearer authorization, `collector` (`--collector`, default
   `dlog`), `plugin` (`dlog`), tracing `id` and an ordered `lines` array.
   First send a `text-log` Collection with `attributes.id` of `dlog` and
   `values` containing the local `YYYY-MM-DD` document, revision and an
   array of lines. Each line contains `parts` with literal `text` and
   optional `role`. Only a single row appended to the last confirmed
   same-day view adds a `text-line` Event in that request. Give it the same
   id attribute, document, revision and UTC `observed_at`, plus the new
   `line` in place of the array. Startup always sends a snapshot alone.
4. Reserve a revision before delivery in `$XDG_STATE_HOME/dlog/stream.sqlite`
   (default state home `~/.local/state`). Start with Unix milliseconds and
   increment by one per change to the document key or rendered parts. Save
   only revision, SHA-256 digest and observation time. Reuse them for the
   same content across restarts. Refuse concurrent writers and invalid state.
5. Suppress unchanged views except on startup, recovery and a 30-second idle
   refresh for Collector health. A missing section can leave the previous
   snapshot stale. A new date always replaces the document.
6. Serialize requests. In follow mode retry network errors, timeouts (15 s),
   HTTP 408, 429 and 5xx with the identical body after 1, 2, 4, 8, 16 and
   then 30 seconds per attempt. Read the latest view after recovery.
   Other unsuccessful responses stop the command. Send operational messages
   to stderr without printing log text, credentials or response bodies.

### Theme command

`dlog theme` validates and inspects the active renderer theme. It has no
`dlog-theme` executable alias and can operate without a primary configuration.

| Boolean option                | Default |
| ----------------------------- | ------- |
| `--preview`, `--no-preview`   | On      |
| `--swatches`, `--no-swatches` | Off     |
| `--check`, `--no-check`       | Off     |
| `--dump`, `--no-dump`         | Off     |
| `--silent`, `--no-silent`     | Off     |

If any positive action option (`preview`, `swatches`, `check`, or `dump`) is
present, unspecified actions begin off. Otherwise the defaults apply. Process
all explicit boolean options in argument order; the last occurrence wins.
`silent` and `--color auto|always|never` do not affect action defaults. An
invocation with no enabled action succeeds without loading a theme or writing
output.

Every active invocation loads and validates the selected theme. Unless
`--silent` is active, it writes `Theme: built-in default` or
`Theme: <absolute-path>` to standard error. Errors are never silenced.

- **preview** writes a fixed deterministic representative log block exercising
  every semantic role;
- **swatches** writes roles in schema order, each as an unstyled role name and
  a styled sample;
- **check** adds no success output and communicates validity through status;
- **dump** writes a complete reusable `dlog-theme/v1` TOML snapshot with every
  role and property explicit and `inherit = false`.

When combined, standard output contains preview, swatches, and dump in that
order with one blank line between enabled output sections. Dumped colors are
the effective theme values before terminal capability conversion, and hex
colors are normalized to uppercase. Preview and swatches use the tail color
policy; check and dump contain no escape sequences.

#### Theme discovery

Choose the first applicable source:

1. Nonblank `DLOG_THEME`; relative paths resolve from the invocation directory.
2. Optional `theme = "path"` in the primary config; relative paths resolve from
   the primary config directory.
3. `theme.toml` beside the primary config.
4. The built-in default.

Explicit environment or config paths support normal path expansion and must
name a readable file. A missing conventional sibling selects the built-in
default. Existing empty, malformed, or schema-invalid theme files are errors.
For `dlog theme`, `DLOG_THEME` does not require a primary config. Without that
environment value, a discovered primary config is fully loaded and validated;
if none is discovered, the command uses the built-in theme.

#### Theme schema

A theme is strict TOML with `schema = "dlog-theme/v1"` and optional
`[roles.<name>]` tables for the ten renderer roles. Unknown roles and
properties are errors. Omitted roles and properties inherit the built-in
theme. `inherit` defaults to true; false starts that role from default
foreground/background and all modifiers false. Explicit false disables an
inherited modifier. `fg = "default"` and `bg = "default"` clear inherited
colors.

Colors are `default`, lowercase ANSI names from `black` through `white`,
canonical `bright_black` through `bright_white`, or exactly `#RRGGBB`
(case-insensitive input). Style properties are `inherit`, `fg`, `bg`, `reset`,
`inverse`, `hidden`, `visible`, `bold`, `dim`, `italic`, `underline`, and
`strikethrough`. `reset` clears composed parent styling before applying the
role. `visible` cancels inherited `hidden`; a resolved role cannot enable both.

The built-in theme uses bright-black dates and entry separators, bold cyan
headings, magenta list markers, italic yellow timestamps, bold strong text,
italic emphasis, inverse inline code, underlined blue wiki links, and underlined
cyan external links. Inverse inline code uses the terminal's default foreground
and background colors in opposite positions, producing an adaptive contrasting
background in both light and dark terminals. Explicit backgrounds otherwise use
the terminal default and all other modifiers are false.

### Rules command

`dlog rules` inspects supported rule types and the active TypeScript
configuration. It has no `dlog-rules` executable alias.

With no nested command, it prints every supported kind (`prefix`, `global`,
`callback`, and `link`) with a short description. `dlog rules info RULE_TYPE`
prints the kind's semantics, a valid TOML configuration example, and sample
append input and output. These two forms do not load configuration.

`dlog rules plugin` loads configuration and prints every enabled, installed
plugin in registration order. Plugins are grouped under the rule file that
declares them and show their protocol, name, expanded command, and arguments.

`dlog rules print` loads configuration and prints every parsed rule file in
effective application order. A Unicode box-drawing frame groups each file:
`┌─` introduces its abbreviated path, `│` connects its plugin and rule-kind
sections, and `└─` introduces the unconditional `TOTAL rules (N)` subtotal.
Blank connector lines separate sections. Disabled rules and plugins are
omitted; a disabled file remains visible with total zero. Absolute paths under
the user's home directory begin with `~`.

`dlog rules print --rules` additionally prints every active plugin and rule.
Rule sections follow configuration order and may repeat when kinds alternate;
they are not regrouped in a way that changes the apparent application order.
Within each section, the `=>` separators align to the widest input in that
section. Visible red backticks surround each input and output. The enclosed
value uses white foreground text on a black background so leading and trailing
whitespace remains visible. `--color auto|always|never` follows the tail
command's color policy and defaults to `auto`; backticks remain visible without
color.

## Configuration discovery

Evaluate these candidate paths in order and load the first readable file:

1. The path in the `DLOG_CONFIG` environment variable, if nonblank.
2. `~/.config/dlog/config.toml`.
3. `./dlog.toml`, relative to the current working directory.

Path expansion expands `~`, `$NAME`, and `${NAME}` in path-valued fields and
rejects references to unset variables. If no candidate is readable, fail with
an error that identifies `~/.config/dlog/config.toml` as the expected
configuration location.

The selected primary file must exist, be nonempty, and declare
`schema = "dlog-config/v1"`. Rule files declare
`schema = "dlog-rules/v1"`. The primary owns singleton application settings;
rule files own only includes, plugins, and processing rules.

### Required configuration model

| Field or operation | Contract                                                                                                                                                                                                                                    |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vaultRoots`       | Required ordered directory paths. Expand each path and select the first existing directory; reject the configuration if none qualify. The selected value is the runtime `vaultRoot`.                                                        |
| `dailyPath`        | Required strftime template evaluated with the local day. Resolve a relative result beneath `vaultRoot`; the returned path must exist and be a regular file.                                                                                 |
| `entryPrefix`      | Required strftime template. Its result precedes entry text exactly; an empty static string is allowed.                                                                                                                                      |
| `theme`            | Optional theme-file path. Expand it and resolve a relative value from the primary configuration parent.                                                                                                                                     |
| `rules`            | One ordered, discriminated list containing prefix, global, wiki-link, and callback rules.                                                                                                                                                   |
| `includes`         | Optional rule files or directories. Resolve every relative path against the primary configuration parent, including nested includes. A directory loads its immediate non-hidden `*.toml` files lexically. Reject cycles and repeated files. |
| `enabled`          | Optional on includes, rule files, plugins, and rules; defaults to true. Disabled content is schema-validated but otherwise inert.                                                                                                           |
| `debugSink`        | Optional line-oriented output destination. Debug output is `[local time] message`.                                                                                                                                                          |

Reject duplicate prefix keys and duplicate global/wiki-link keys. The current program treats a global string and a global pattern as distinct only when the configuration representation considers those keys distinct; preserve that rule in the chosen portable format.

### Multiple literal inputs

Every rule kind accepts `match` as either a nonempty string or a nonempty
array of nonempty strings. A list represents consecutive substitutions at that
rule's position, in array order. Each substitution sees the previous one's
output; callbacks receive the entry before their individual substitution.
Duplicate-key validation applies to every input, within and across rules.
Disabled lists are schema-validated but do not register keys.
Pattern and named matchers remain scalar and mutually exclusive with `match`.
Rule inspection counts a list as one configured rule and prints its complete
JSON input array with the shared replacement or plugin.

### Callback contract

A dynamic global substitution callback receives:

```text
replace(fullEntryBeforeThisRule, matchedText) -> string | no-change | empty-string
```

The callback is invoked once per match. `fullEntryBeforeThisRule` is the complete entry as it existed immediately before this rule began; it is not recomputed after earlier matches of the same rule. Return semantics are:

- **string**: replace that match with the string;
- **no-change** (for example, null): leave that match unchanged;
- **empty string**: delete that match.

The portable implementation may represent callbacks as named plugins, commands, expressions, or host-language functions. It must make their invocation and three return states unambiguous.

### Optional host helpers

For parity, configuration callbacks may need these operations:

- `dir(path) -> boolean`: expand the path and test whether it is a directory.
- Clipboard read and write: return trimmed clipboard text and replace clipboard text, respectively. These are host integrations, not required in a headless deployment.
- External-tool methods described next.

### External-tool contract

Dynamic callbacks can invoke a configured executable synchronously.

1. Setting a tool path clears prior output and sets its exit status to a nonzero sentinel.
2. A path containing `/` resolves as a path relative to the process working directory if it is not absolute. A bare name resolves through the process `PATH`.
3. Only executable files qualify. Cache both successful resolution and missing/nonexecutable results by the original requested name.
4. Running a missing tool is an error.
5. Invoke the resolved executable with an explicit ordered string array, capture
   standard output, trim it, and retain the numeric process exit status. No
   shell parses arguments, expands variables or globs, or implements pipelines
   and redirection.
6. `toolSuccess` is true only for status `0`; `toolError` is true for every other status. `toolOutput` returns the trimmed captured output.
7. An availability query reports whether a requested tool resolves to an executable file, using the same resolution cache.
8. The currently selected tool can be invoked again with a new argument array without being named again; doing so clears prior output and refreshes the exit status exactly as naming the tool again would.

This explicit-argv contract is a deliberate safety incompatibility with the
legacy shell-built raw argument string.

## Entry processing

### 1. Timestamp-prefix preprocessing

Start each entry with `timestamp = local now` and `text = input`.

#### Relative form

If input matches this form, process it first and return immediately from preprocessing:

```text
-<duration>|<optional whitespace><text>
```

`duration` consists only of digits, `h`, and `m`. Interpret these recognized forms as a duration in the past:

| Form   | Meaning                   |
| ------ | ------------------------- |
| `N`    | N minutes ago             |
| `Nm`   | N minutes ago             |
| `Nh`   | N hours ago               |
| `NhMm` | N hours and M minutes ago |

A syntactically accepted duration that matches none of those four forms subtracts zero. This follows the current implementation and should not be replaced with stricter validation in compatibility mode.

#### Absolute form

Otherwise, if input starts with exactly four digits, optionally contains a colon between the digit pairs, and then a pipe, consume it:

```text
HHMM|<optional whitespace><text>
HH:MM|<optional whitespace><text>
```

Interpret the four digits as a local clock time using the host date-time parser. The current behavior relies on that parser rather than independently validating hour and minute ranges.

#### Up-arrow shorthand

After absolute-prefix handling (or if neither timestamp form matched), replace a remaining text value exactly equal to `.` with the Unicode marker `⬆︎`. The relative branch returns before this rule, so `-5|.` remains `.` rather than becoming the marker.

If a caller supplies an explicit timestamp parameter and the input also carries either timestamp prefix, raise an error. The normal CLI does not supply an explicit timestamp; this rule exists for library-level callers and tests.

### 2. Ordered substitutions

Apply all prefix substitutions in registration order, then all global substitutions in registration order. Finally trim leading and trailing whitespace from entry text.

#### Prefix substitutions

A prefix key is a case-sensitive literal. It matches only this regular expression:

```text
^<escaped key>(\s|$)
```

The match consumes one following whitespace character when present. For a static replacement, append one trailing space at registration time unless the replacement already ends in a space. A dynamic replacement is not auto-spaced.

#### Global substitutions

A global string key is a case-sensitive literal replacement everywhere it occurs. A pattern key runs according to its pattern engine everywhere it matches. Each rule sees the output of prior rules.

A supplied phone-number helper is equivalent to this case-sensitive pattern:

```text
(?<!\d)(?:1[-.\s]?)?(?:\d{3}-\d{3}-\d{4}|\(\d{3}\)\s*\d{3}-\d{4}|\d{3}\.\d{3}\.\d{4}|\d{3}\s+\d{3}\s+\d{4}|\d{10})(?!\d)
```

It recognizes common North American ten-digit forms, with an optional leading `1`.

#### Wiki-link substitutions

A wiki-link substitution is a literal, case-sensitive global substitution whose replacement is:

```text
[[page]]
[[page|display]]
```

A link can be configured as a page string, as a page/display pair, or from an already wrapped `[[page]]` string. An `alias` input field maps to `display` for configuration ergonomics. Empty page values are invalid.

### 3. Render the entry

If configured, call `entryPrefix(entryText, timestamp)` and concatenate its result directly before the entry text. Otherwise use the entry text alone. The append command's blank check happens **after** this concatenation.

The bundled default configuration uses this formatter:

```text
- *HH:MM* -
```

That output is necessary for newly appended content to survive the document writer's standard-entry filter.

## Daily-document writer

### Section selection

1. Read the whole selected document as lines.
2. Select the first line whose trimmed value is exactly `# Log`.
3. The section begins on the following line and ends immediately before the next nonempty trimmed line that starts with `#`, or at end of file.
4. If no `# Log` header exists, raise an error.
5. Within the range, trim every line and discard blank lines.

Only the first matching `# Log` section is meaningful.

### Normalize and append

Given the extracted lines plus an optional new rendered entry:

1. Add the new entry unless it is blank.
2. Retain only standard entries matching `^(- \[ \] )?- \*\d\d:\d\d\* -\s`. All other nonblank content in the log section is discarded.
3. Apply the compatibility split routine below.
4. Sort entries by the lowercase form of the **whole line**.
5. Remove exact duplicate strings. Case differences are not duplicates.

For the normal `- *HH:MM* - …` format, lowercasing and sorting the whole line produces chronological order. This is not a timestamp parser; a different prefix can sort unexpectedly.

### Compatibility split routine

Run this routine for each retained entry before sorting. It preserves the current fixup behavior for task lines that contain an embedded timestamped entry.

Search the entry using the first match found in this order:

1. From the beginning, a complete task form:
   ```text
   - [ ] - *HH:MM* - <one-or-more characters> (@20YY-MM-DD)
   ```
2. A `- *HH:MM* - <one-or-more characters>` substring, searched starting at character index 1.
3. A `*HH:MM* - <one-or-more characters>` substring, searched starting at character index 5.

For a match, remove the extracted timestamped substring from the original entry to form a residual. If the residual matches the leading unchecked-task prefix `^- \[ \]( -)?\s*`, replace the residual with an empty string. Replace the original list element with the residual when it changed; append the extracted entry as a new list element, adding a leading `- ` if absent.

This may create blank residual entries. Preserve that quirk; the writer renders them as blank lines.

### Change detection and serialization

The writer returns `false` and leaves the file untouched only when its normalized result has the same digest as the source representation. Otherwise it returns `true` after overwriting the same file in place.

The digest algorithm is intentionally part of compatibility:

1. For each side, remove trailing blank strings from its list.
2. Append a synthetic `count=<N>` string.
3. SHA-256 hash the bytes of each string in order.

For the source side, `N` is `sectionEndIndex - sectionStartIndex - 1`, where `sectionStartIndex` is the line after `# Log`; for the normalized side, `N` is the number of normalized list elements. This physical-line count makes blank-line layout influence whether a fixup writes.

When serializing a changed document:

- Preserve content before the log section.
- Emit one blank line after `# Log` when there are entries.
- Emit each normalized list element followed by a newline; blank residuals therefore become blank lines.
- Emit one blank line before the next heading when entries exist.
- Preserve content after the section.
- Strip the final emitted line before writing. Consequently, output normally has **no terminal newline**, and any leading/trailing whitespace on the document's final line is removed.

The current writer overwrites the target directly. It does not create a temporary file, lock the document, preserve unrelated content within `# Log`, or protect against concurrent writers.

## Fixup watcher behavior

The watcher computes SHA-256 of the entire current daily document in 1 KiB chunks. Its state machine is:

1. On startup, observe the hash and mark the file for fixup.
2. When the next poll observes the same hash, treat the change as stabilized.
3. The initial stabilization runs fixup immediately when the process has been running no more than ten seconds.
4. Later stabilized changes wait for `writeDelay`, then rehash. A change during that delay cancels and postpones the fixup.
5. After a fixup, rehash so the watcher's own write is not treated as an external change.
6. In once mode, exit after this initial fixup cycle. In loop mode, sleep for the configured poll interval and continue.

When configuration caching is enabled, reload configuration on first use and when the local calendar day changes. When disabled, reload whenever the watcher asks for configuration, including multiple times within one polling iteration.

Start a separate watchdog using the monotonic clock. The main loop pets it once per outer iteration. Log a warning after 60 seconds without a pet and terminate the process with status `7` after 120 seconds without a pet. A blocking configuration load or fixup can therefore cause watchdog termination.

## Optional integrations and deployment

### Spotify current-track utility (not bundled by this implementation)

The supplied helper is an optional standalone executable suitable for a dynamic substitution. Its behavior is:

- Read user credentials from `~/.config/erebusbat/spotify_client.yml`: `client_id`, `client_secret`, and optional `port` (default `8888`). Missing credentials terminate with an error.
- Persist access and refresh tokens at `~/.config/erebusbat/spotify_token.yml` with `access_token`, `refresh_token`, and `expires_at` epoch seconds.
- Consider an access token valid only if it expires more than five minutes in the future. Otherwise refresh it when a refresh token exists.
- If no valid token exists, run an authorization-code OAuth flow with scope `user-read-currently-playing`, local callback `http://localhost:<port>/callback`, and an automatically opened browser.
- Request the Spotify currently-playing endpoint with a bearer token. A playable track returns:
  ```text
  [🎵 <title> - <artist1>, <artist2>](<Spotify URL>)
  ```
- Return these user-visible errors for the corresponding outcomes:
  - `❌ SONG ERROR: No track currently playing` for a 204 response or a non-track item;
  - `❌ SONG ERROR: Access token expired, please re-authorize` when a 401 cannot refresh;
  - `❌ SONG ERROR: API request failed (<status>)` for another HTTP response;
  - `❌ SONG ERROR: <exception message>` for a caught request/runtime error.

The helper prints progress during initial authorization in addition to its final result. A caller that needs only one replacement string must account for that behavior.

### Container image

The TypeScript production image compiles the application as a standalone musl
executable and runs it on Alpine. Its entrypoint is `dlog`, and its default
arguments are `fixup --watch`; callers can replace those arguments to run any
other subcommand.

The bundled Compose deployment:

- mounts the existing configuration directory read-only at `/config` and sets
  `DLOG_CONFIG=/config/config.toml`;
- mounts the existing vault read-write at `/vault`, which is one of the
  configured `vault_roots`;
- supplies the deployment time zone through `TZ`, because document selection
  and entry timestamps use container-local time; and
- restarts the watch process unless it is explicitly stopped.

The legacy container behavior from the Ruby implementation is not reproduced.
That image bundled an unrelated `markdown-tool`, used Ruby configuration at
`/config/vault.rb`, and assembled watch arguments from environment variables.
Those mechanics are not part of the TypeScript container contract.

A desktop launcher integration simply forwards one text argument to the append command. The supplied local wrapper activates a runtime manager when present, changes to the installed application directory, and forwards all arguments.

## Portability and safety constraints

A duplicate must preserve local-time behavior, Unicode text (including `⬆︎` and emoji), and the Markdown/link literals above. It may improve process isolation, argument escaping, durability, file locking, or configuration safety only when it deliberately documents the resulting compatibility difference.

In particular, do not silently change these behaviors in a strict replica:

- The daily document must already exist.
- `# Log` is required and only its first exact occurrence is used.
- The writer deletes nonstandard content from the log section.
- Sorting is lexical over lowercase whole lines, not a semantic timestamp sort.
- Serialization strips the document's final line and normally removes the terminal newline.
## Structured capture library

`src/capture-append.ts` exposes `CaptureAppender.append({ line, capturedAt? })`
for in-process capture services. It loads the same TOML configuration, applies
the same rules and plugins, discovers the daily document, and uses the existing
document normalization/deduplication behavior. It neither invokes the CLI nor
creates missing notes. It resolves after successful append or an unchanged
duplicate; failures reject. Callers serialize complete operations when needed.

`capturedAt` is an optional RFC3339 string with uppercase T/Z or a numeric
offset, valid Gregorian year 0001..9999, and optional fractional seconds.
Leap seconds and offset hours above 23 are rejected. The instant is interpreted
in the process timezone for day selection. When absent, the appender samples
its injected clock. The line is nonblank scalar text, at most 16384 UTF-8 bytes,
without CR/LF/U+0085/U+2028/U+2029.

Structured captures treat timestamp-looking prefixes as literal text, including
when capturedAt is omitted. The existing dot expansion and rule processing
remain active; processed text may be trimmed or replaced. Empty processed text
fails. CLI timestamp-prefix behavior is unchanged.
