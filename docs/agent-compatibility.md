# Coding-harness compatibility contracts (#0466)

How RepoOS decides whether an installed coding harness is safe to drive, what
"verified" means, how a release becomes certified, and how to add or upgrade a
harness. Read this before touching `src/core/agent-compatibility.ts`,
`src/core/agent-compatibility.json`, `src/core/agent-contract.ts`, the
compatibility UI in `AgentsView.vue`, or the user-docs page.

## The problem

Detection on `PATH` only proves a binary exists. It says nothing about whether
this release's CLI behavior still matches what the adapters in
`src/server/agents.ts` depend on (`run --format json` event shapes, resume
flags, permission flags, cancellation). Versioned compatibility contracts make
that an explicit, evidence-based claim instead of a hope.

## Pieces

- `src/core/agent-compatibility.json` — the source-controlled manifest (`schemaVersion`,
  `contracts[]`). Each contract records canonical `cli` id, `supportedMajor`,
  `supportedRange` (semver-ish), `newestCertifiedVersion` (null until a release
  is certified), `knownIncompatibleRanges`, `requiredCapabilities`, `verifiedAt`,
  `verificationSource`, `upgradeGuidance`, `officialUrl`.
- `src/core/agent-compatibility.ts` — loads the manifest and maps
  `(cli, installedVersion, drivable)` → a `CompatibilityStatus` + explanation.
  The loader is deliberately **non-throwing**: a build that predates the copy
  step degrades to an empty manifest (everything renders "not yet probed")
  rather than crashing the CLI/server at import time. `scripts/copy-assets.mjs`
  copies the JSON into `dist/` (tsc never emits JSON siblings); the
  `built dist artifact` test in `agent-compatibility.test.ts` fails the gate if
  that copy is missing.
- `src/core/agent-contract.ts` — the adapter contract suite: a probe per seam.
  Framework is generic; command templates start with OpenCode v2 and live in
  `CONTRACT_TEMPLATES`.
- `src/commands/doctor.ts` — wires the opt-in live probe as
  `repoos doctor --probe <cli> [--yes]`.
- UI: `AgentsView.vue` renders the status pill next to each detected harness;
  `doctor.ts` (`checkAgentCompatibility`) adds a doctor finding per enabled
  harness (verified→pass, unsupported→fail, otherwise warn — exit code flips
  when a finding is `fail`, same as every other doctor finding).

## Statuses

- **Verified** — installed release is inside `supportedRange` AND the manifest
  has `verifiedAt` + `verificationSource` (evidence). `verified` is
  *unreachable* until a maintainer deliberately records evidence — see
  certification below.
- **Upgrade recommended** — older than `supportedMajor`. Work still permitted
  if local capability checks pass.
- **Newer than verified** — newer than `newestCertifiedVersion` (once a
  certified baseline has been recorded), or a major above `supportedMajor` for
  which no breakage has been recorded. Not blocked; guidance points at
  `repoos doctor --probe`. This is the rung that implements the task's non-goal
  ("do not block all newer releases by default; prefer visible uncertainty plus
  a safe probe") — a higher major is never `unsupported` merely for being higher,
  only when it sits in a `knownIncompatibleRanges` family or a required
  capability is missing.
- **Unsupported** — inside a `knownIncompatibleRanges` family, outside
  `supportedRange` on the low side, or a known-undrivable harness (one with no
  RepoOS driver).
- **Not yet probed** — no contract, version unparseable, or
  `supportedRange`-compatible but without certification evidence yet.

Advisory only: version never overrides the local capability checks the runner
actually does.

## The adapter contract suite

`runAdapterContract({ cli, bin?, mode, workDir? })` in `src/core/agent-contract.ts`
probes the seams RepoOS depends on, each against the binary in an isolated
temporary directory:

| Seam | What it proves | opencode v2 invocation |
| --- | --- | --- |
| version | `--version` parses to a real version | `--version` |
| help | `--help` prints usage text (flag shape) | `--help` |
| model-discovery | a model listing is available | `models` |
| headless-one-shot | a controlled run completes with an answer | `run --format json --dir <fixture> --auto <trivial prompt>` |
| structured-events | the `--format json` stream parses to known event shapes with a session id | (same run's stdout) |
| auto-permissions | the run accepts `--auto` and completes without a permission prompt | (same run) |
| session-continuation | a follow-up resumes the same session | `run --format json --dir <fixture> --session <id> --auto <prompt>` |
| cancellation | SIGTERM stops a run promptly | (a second run killed at ~300 ms) |

Two modes: **fixture** (deterministic, against a fake binary that exercises the
same argument shapes — what the test suite runs) and **live** (the same seats
against the real installed binary — `repoos doctor --probe`). The one-shot,
resume, and cancellation seams each start a real harness run in live mode, so
all three can consume provider tokens. The Codex one-shot additionally requires a successful shell command event with the expected output, using the engineer permission flag. Plain doctor warns when distinct Codex installations are found on PATH, since an older code-mode host can break a newer CLI.

### Probe model pins and cost expectations

Every probe pins a cheap model by default instead of running the user's
configured (possibly flagship) default. The pin applies to the one-shot, resume,
and cancellation runs, is printed as `model: <id>` in `doctor --probe` /
`certify` output (JSON results carry `model`), and is recorded in the manifest's
`verificationSource` (or `harness default model` when no pin applies).
`DEFAULT_PROBE_MODELS` in `src/core/agent-contract.ts` is the source of truth;
the fixture suite resolves the same pins, so its argument-shape assertions cover
the live argv.

| Harness | Pinned probe model | Argument shape / notes |
| --- | --- | --- |
| `opencode` | `deepinfra/deepseek-ai/DeepSeek-V4-Flash-0731` | `run --model <id> …` (both v1 and v2 templates) |
| `claude code` | `claude-haiku-4-5-20251001` | `--model <id>` (Haiku 4.5) |
| `qwen code` | `qwen3.8-flash` | `--model <id>` before `-p` (the prompt flag consumes the next token) |
| `kiro` | `auto` | `chat --model auto …` (Kiro's portable auto selector; no account-specific pin) |
| `codex` | `gpt-5.6-luna` | `--model <id>` |
| `cursor` | `composer-2.5` | `--model <id>` (Cursor's fast Composer tier) |
| `antigravity` | `gemini-3.8-flash-low` | `--model <id>` |
| `github copilot` | `copilot-auto-efficiency` | maps to `--model auto --auto-tier balance`; GitHub retired the efficiency tier (#1088) |
| `crush` | harness default | no portable pin: Crush model ids are provider-qualified per user configuration. The contract still supports `run --model <model\|provider/model>` for explicit overrides. |
| `pi` | `openrouter/deepseek/deepseek-v4.1-flash` | splits into `--provider openrouter --model deepseek/deepseek-v4.1-flash` |
| `muse` | `muse-spark-1.3` | `exec --model <id> …` (after the subcommand) |

`--model <id>` overrides any pin for every harness with a model flag;
`--model default` skips the pin and uses the harness's own configured default
(for example Crush's configured model, or a user's selected model). Pins are
cheap, not free: a live probe still starts 2–3 real harness runs (one-shot,
resume where supported, cancellation) and each harness sends its own system
prompt and tool definitions, so tokens can be several thousand per run even on a
tiny model. The probe remains opt-in, `certify` skips already-certified versions
unless `--force` is passed, and fixture mode makes no provider calls. If a pinned
model is unavailable on your account/plan, rerun with `--model <available-id>`.

The probe pins are deliberately separate from the Debugger built-in agent's
default model in `src/server/agents.ts` (`debuggerAgent`): that is a code default
for the Agents page, overridable per user there, not a probe setting.

Where a seam's output is opencode-specific (`--format json` events), the
validator lives in the same module: `parseEventStream` /
`validateEventStream` / `extractSessionId`. They check *shape* (JSON lines,
known event types, session id presence) — the full transcript parser for the
real runner stays in `src/server/agents.ts` (`parseJsonEvent`); a probe is a
contract check, not a reimplementation.

## Credential / privacy boundaries

- Default detection (`detect.ts`) and plain `repoos doctor` are offline and
  token-free: they read `--version` and static manifest metadata, nothing else.
- The live probe (`repoos doctor --probe <cli>`) is **opt-in**: it prints an
  explicit warning that provider credentials may be used, confirms on a TTY
  (or requires `--yes` headless), runs only in a throwaway temp dir that may be
  pre-`git init`'d, uses a prompt that contains no task/project content
  ("Reply with the single word OK."), and removes the fixture afterwards.
- No telemetry, no version reporting, no background network calls.

## Certification and upgrade workflow (one documented path)

1. Install the exact release you want to certify.
2. Run `repoos doctor --probe <cli> --yes` in an isolated checkout and watch
   **all** seams pass.
3. Edit `src/core/agent-compatibility.json` in the same change:
   - bump `newestCertifiedVersion` (and `supportedRange` / `supportedMajor` if
     the line moved);
   - set `verifiedAt` (ISO date) and `verificationSource` (the probe command +
     result line, e.g. `repoos doctor --probe opencode --yes`, the installed
     version, date). Never set evidence without a real passing run — that is
     the "no undocumented optimistic version bump" rule.
4. Update the user-docs table row (the drift test
   `harness-compat-docs.test.ts` enforces the supported-range, newest-certified,
   status, verified, and official-link columns match the manifest).
5. Commit manifest + docs together with the probe evidence; `repoos check`
   passes before the change lands.

Adding a *harness*: add its command templates to `CONTRACT_TEMPLATES` in
`src/core/agent-contract.ts` (including `modelArgs` and a cheap pin in
`DEFAULT_PROBE_MODELS`, or a documented reason no portable pin exists), add a
manifest entry (start with `verifiedAt:
null` — honest "pending"), and add fixture coverage in
`src/ui-app/tests/agent-contract.test.ts` that proves the argument shapes.
Contract fixtures must stay credential-free and deterministic; where a harness
cannot be tested in public CI, record the manual procedure and leave the
manifest entry pending.

## CI coverage and the deferred canary

- The deterministic fixture suite runs on every change through `repoos check`
  (the `tests` step) — that is the CI-visible contract job today. It exercises
  every seam against a fake binary and needs no credentials.
- A **per-release job pinned to a certified version** is not meaningful yet:
  nothing is certified, so there is no pinned release to hold. It is added
  together with the first certification (step 3 above), which is where the
  evidence it would assert on is produced.
- A **scheduled latest-stable canary** is deliberately **deferred**, not
  silently omitted: it needs paid provider credentials/licensing that public CI
  must not carry, so it cannot run for this repo at this time. When it is added,
  it must run out-of-band from public CI, file an actionable task on failure,
  and **never** auto-edit `supportedRange` / `newestCertifiedVersion` — a canary
  failure must not silently redefine support (only a human-certified manifest
  update may).

## Worked example: OpenCode v2

Templates in `OPENCODE_CONTRACT` mirror `agents.ts`:
`run --format json --dir <dir> --auto <prompt>` for turns (the probe inserts
the pinned `--model deepinfra/deepseek-ai/DeepSeek-V4-Flash-0731` right after
`run`, unless `--model` overrides it),
`run --format json --dir <dir> --session <id>` for follow-up. The fixture
opencode in `agent-contract.test.ts` echoes `--auto`/`--session` shapes and a
four-event `--format json` stream. The manifest entry stays
`verifiedAt: null` until a maintainer runs the live probe and records the
evidence — "do not claim v2 support until it passes the implemented contract
suite."

## Worked example: Crush (v0.97.x)

Crush (`github.com/charmbracelet/crush`) is the second harness after kiro whose
default headless mode is plain text. `crush run --quiet <prompt>` streams
assistant text to stdout and exits; `run --json` / `run --format json` are
unknown flags, so the `structured-events` and `session-continuation` seams are
skipped and the command templates use `parseCrushRun` (plain text, no session
id). Three adapter properties are worth recording because they differ from every
other driver:

- **Auto-approval is a property of the mode, not a flag.** A non-interactive
  `crush run` session auto-approves every permission request
  (`InitCoderAgentNonInteractive` calls `Permissions.AutoApproveSession`).
  `--yolo` is a TTY-only root flag that `crush run` rejects, so
  `engineerPermissionGaps` returns no gap and the launch carries no bypass flag.
  `ContractCommandTemplates.autoPermissions: "mode"` encodes that honestly in the
  probe instead of inventing a flag.
- **Cancellation needs SIGINT.** Crush installs a SIGINT handler only
  (`signal.NotifyContext(ctx, os.Interrupt, os.Kill)`); SIGTERM has no handler
  and orphans the run's tool subprocesses, while SIGINT cancels gracefully and
  reaps them. `engineCancelSignal` returns SIGINT for crush, and
  `ContractCommandTemplates.cancelSignal` exercises the same signal in the
  probe.
- **No read-only mode.** There is no Crush equivalent of opencode's
  `--auto`-less authoring run, so a PM (or any advisory) turn gets full tool
  access. RepoOS still applies the PM's output only via `patchTaskFile`, but the
  isolation the other drivers provide is unavailable here — a recorded
  tradeoff, not an equivalent.

The child env forces `CRUSH_CLIENT_SERVER=0` (`harnessChildEnv`) so a user's
exported value cannot turn a managed run into a detached `crush server` with
degraded streaming — the same rule as opencode's `--standalone`. Session id and
usage are captured post-run: `crush session list --json` before and after the
turn names the new session by diff (`pickNewCrushSessionId`), and
`crush session show <id> --json` supplies `cost` (USD), `prompt_tokens`, and
`completion_tokens` for the Tokens tab. `--continue` is never used, since it
attaches the most recent session in the cwd. Note the token profile: even a
trivial prompt reports ~13k prompt tokens because Crush sends its own system
prompt and tool definitions — expected for this class of harness, not a bug.
## Worked example: Muse Code (1.4.x)

Muse Code (Meta's terminal coding agent, `muse`) streams one MSP-envelope JSON
object per line under `muse exec --json`
(`{ stream: { kind, id }, payload_type, payload }`). Three adapter properties
are worth recording because they differ from the neighboring drivers:

- **Session id is the envelope's stream id — and only UUIDs are accepted.**
  Every record carries `stream: { kind: "session", id }`; when `--session-id
  <UUID>` was passed, that id comes back as the stream id, so a second `exec`
  with the same id provably resumes the same conversation (confirmed live: two
  runs with one id reported the identical stream id). Anything else exits 2
  (`invalid --session-id: repoos-test-engineer (expected a UUID, ...)`), so
  RepoOS mints a random UUID per conversation instead of the deterministic
  `repoos-<task>-<role>` shape pi uses. `--session-id` both mints and resumes;
  there is no `--continue` equivalent in the driver.
- **Trust and approval are per-turn flags, never remembered.** Every RepoOS
  invocation carries `--trust-workspace` (without it the worktree loads as
  untrusted — no AGENTS.md/rules/skills, delegation disabled — confirmed live),
  `--approval-mode never`; engineer turns also pass `--yolo` (sandbox off, the codex-bypass analogue — the sandbox blocks `repoos update --shots` writing the main board, #1040) while one-shots keep the sandbox on, and
  `--max-model-steps 50`. Advisory (PM/reviewer/CTO) turns add
  `--disable-write` + `--disable-shell`: a write attempt is refused with a
  read-only notice and nothing is created (confirmed live). The tradeoff is
  recorded, not faked: a muse PM cannot execute `repoos` CLI commands itself
  and a muse reviewer cannot run `git diff` or tests — file reads still work,
  and output is applied through RepoOS's own patch path.
- **Cancellation is plain SIGTERM; tokens are reported, cost is not.**
  SIGTERM stopped a long run promptly with no orphaned children (confirmed
  live), so the driver keeps the default signal (no crush-style SIGINT). The
  terminal `run.usage` record carries per-turn `payload.models[]`
  (`input_tokens`, `output_tokens`, `cached_tokens`, `calls`) — even a trivial
  prompt reports ~26–29k input tokens because Muse sends its own system prompt
  and tool definitions — but no cost field, so the Tokens tab shows tokens
  with cost unknown. Tool calls surface as
  `task.lifecycle.side_effect_intent` (`operation: "tool:<name>"`,
  `idempotency_key: "tool:<call_id>"`) closed by `tool.result`
  (`call_id`, `text`, `correlation_facts.tool_name/outcome`); tool input args
  are not in the stream, so cards carry name + output only.

Live evidence (2026-11-05, muse 1.4.14, `--model muse-spark-1.3`,
`--max-model-steps 3`, throwaway git-initialized temp dirs, sandbox on): basic
`exec --json` shape + usage (40 lines, terminal `run.terminal.completed`
`text: "OK"`); resume with one UUID across two runs (same stream id);
read-only write refusal (no file created); `git status` under read-only flags;
`ls` under read-only flags (model used the `search` tool instead);
SIGTERM cancel of a long run (process dead, no orphans); UUID rejection
(exit 2); no-`--trust-workspace` degraded mode (exit 0, "workspace is
untrusted"). These runs answer the driver's open questions; they are NOT
certification, so the manifest entry stays `verifiedAt: null` until the human
records a real probe (#1039).

Model discovery: there is no `muse models` (unknown subcommand). Per-model
validation is `muse model-profile show <model>` (offline, exact for the
binary), so the contract's model-discovery seam passes with the claude-style
note and the driver pins a fixed list (default `muse-spark-1.3`;
`muse-spark-1.3-contributor` is worth listing for contributor-mode runs).
`--reasoning-effort` tiers exist in the CLI but RepoOS has no per-task
reasoning path to forward, so runs use the CLI default (`high`).
