# Changelog

## Unreleased

- Fix: after the MCP host dies, an uncaught failure no longer turns into a 100% CPU write loop when the stderr pipe is broken; the diagnostic handlers absorb the broken sink instead of re-entering themselves, and shutdown also exits when suspending workers throws synchronously (#3).

- Fix: a missing `provider/model` now fails even when another provider lists the same string as a model ID. Adding a custom provider no longer opens the original built-in endpoint to existing sessions.
- Security: provider checks omit raw credential commands and OAuth responses from MCP diagnostics.
- Maintenance: pin the Pi SDK, Durable and Chord to 1.10.0 and add Pi 1.9.0 and 1.10.0 to CI. The bridge still links the locally installed SDK.

- Coordinator plans now accept `fallbackModels` per member. Set it to `[]` to keep a member on its selected model even when the server has a fallback.
- Fix: new model lookups pick up edits to Pi’s `models.json` without restarting the bridge. Previously the scope could change while the catalog still listed the old models.

- Security: keep raw Pi model diagnostics out of MCP responses. Malformed `models.json` can expose parts of API keys in parser errors. `init`, `models` and failed model lookups now point to the configuration without quoting it.
- Maintenance: test Pi 1.8.0 in CI and refresh the installation dependencies, including the MCP SDK and Zod. Runtime Pi still follows the local installation.
- Upgrade: pin Pi Durable and Chord to 1.8.0. Recovery now copies frozen checkpoints before repairing interrupted calls. Back up `durable/v2` before upgrading because opening a job migrates its SQLite database. See [task recovery](docs/reference.md#task-recovery).

- Fix: attachments and explicit resources reject named pipes, including symlinks to them, without waiting for a writer before the run's deadline exists.
- Fix: consecutive provider fallbacks inherit the current thinking level, including a preceding fallback's override or a restored durable session, instead of reverting to the original launch level.
- Fix: concurrent server starts serialize migrations of older durable catalogs and recheck their columns under the write lock, preventing duplicate-column startup failures while preserving stored sessions.
- Fix: waiting on an empty set of delegates returns immediately in every wait mode; coordinator waits still include dispatches whose startup is pending.
- Fix: `run` progress values increase on every notification even during a slow model turn, as MCP requires; the message still reports the actual turn and numeric token `0` remains supported.

- Fix: a follow-up refused during authentication or task creation preserves the previous run's partial findings; accepted or cancelled follow-ups do not inherit them.
- Fix: `run` sends progress notifications for numeric token `0`, as required by the MCP token schema.
- Fix: coordinator `delegate_get` retains `salvagedText` from failed or aborted children, so reading their report does not drop findings written before interruption. Their failure state remains unchanged.
- Fix: durable sessions restore the checkpoint's model and thinking level after a provider fallback, including completed-history follow-ups and crash recovery. Reloading previously retried the original failed provider and reset the thinking level.
- CI: add Pi 1.4.0 alongside the legacy SDK matrix.

- Fix: the status line's wrap mode no longer crashes with an unhandled EPIPE when the wrapped command exits without reading stdin (#2); the line still renders.

- Security: delegates now apply Pi's project trust, ignoring an untrusted project's `.pi/mcp.json` and `.pi/settings.json`. Previously an untrusted repo's `.pi/mcp.json` could replace a selected server's command.

- Fix: `nativeMcp` also refuses grants of only tools hidden in `mcp.json`, including resource tools when every selected server is hidden. Stored jobs are not re-checked.

- Docs: turn and time budgets are always on; `maxToolCalls` is an optional cap, including its 75% reminder.

- Fix: on macOS, stdio servers starting orphaned under PID 1 (launchd) exit before recovering durable jobs. On Linux, PID 1 may be a live containerized MCP host, so an orphan is detected by the watchdog only if it is reparented after startup. The watchdog detects reparenting everywhere (including to a subreaper), so a reused host PID cannot keep an orphan alive; `PI_DELEGATE_HOST_WATCH_MS` configures its interval (default 30 seconds).

- `nativeMcp` delegates (including coordinator members and recovered durable jobs) no longer depend on the `exposure` in `mcp.json`: the bridge treats each selected server as `direct` in memory, so every MCP tool named in `tools` is declared to the delegate, and `codemode` scripts reach the same named tools. Servers can stay `deferred` or `codemode` in the `mcp.json` that interactive Pi shares, keeping their tools out of every interactive session. `hidden` is kept for servers and single tools (`toolExposure`), so a hidden tool stays unreachable even when named; `mcp.json` is never written.
- Renamed to pi-durateam: the npm package (`pi-durateam`), the GitHub repository (`Nyarlathoteppppp/pi-durateam`), the MCP Registry name (`io.github.Nyarlathoteppppp/pi-durateam`) and the skill path (`skills/pi-durateam/SKILL.md`). The `pi-durabletask-mcp` command still works as an alias of `pi-durateam`. Configuration, `PI_DELEGATE_*` environment variables, stored state and tool names are unchanged.
- Fix: `nativeMcp` with `mcpServers` whose effective `tools` hold no tool from those servers (for example `tools` omitted, so the read-only default applies, or only `codemode`/`tool_search`, which reach only named MCP tools) is now refused before anything starts, instead of running a delegate that silently has none of the servers' tools. The error names the servers, the effective tools and the `mcp__<server>__<tool>` names to add; `tools: []` stays a tool-free run. This covers `spawn`, `run`, every `spawn_batch` task (one refuses the whole batch) and coordinator members, whose dispatch errors now name the plan's `taskIndex` rather than the position in that dispatch. Stored durable jobs still recover and load as before.
- Opt-out `PI_DELEGATE_SECRET_GUARD=0`: turns off the secret-path guard for the whole server (tool paths, `grep` exclusions, attachments, `resources` and `saveTo`), so delegates read `.env` or `~/.ssh` like any other file. On by default, and any other value keeps it on; `init` reports it under `permissions.secretPathGuard`.
- Fix: with `PI_DELEGATE_MAX_DURATION_MS` at 55 minutes or more, every provider whose OAuth tokens last an hour (Antigravity/Google) was reported under `failingProviders` with "OAuth refresh returned a token that expires too soon", even right after a fresh login. The up-front credential check asked for a token valid for the whole run plus 5 minutes; it now asks for at most 30 minutes, since Pi refreshes the token again before each request.
- Opt-in `PI_DELEGATE_DEADLINE_GRACE_MS`: a run that reaches its deadline loses its tools (no new tool call starts, pending questions are withdrawn) and is told to answer; it is aborted only if it has not answered when this grace period ends too. A run already writing its answer finishes it, and the next run gets its tools back. Off by default: the deadline aborts as before.
- Coordinator members without `maxDurationMs` get the `spawn` default (`PI_DELEGATE_SPAWN_DURATION_MS`) instead of a fixed 4 minutes: their turn and tool-call budgets bound the work, and the deadline guards against a hung provider. The recipes in the docs no longer set deadlines.
- Durable stores reclaim the free pages left by checkpoints, which rewrite the whole transcript (typically half of each store): a finished store is compacted when it is closed, and over `PI_DELEGATE_STORAGE_LIMIT_MB` finished stores are compacted before any history is deleted for size.
- Finished results name the model that answered: `wait` (single and batch), coordinator `delegate_wait` and `delegate_get` now carry `model` and `thinking`, and the team `reportIndex` records `thinking` and follows a provider-error fallback instead of keeping the start receipt's model. `run` already did; polls of running work are unchanged.
- Skill: ask delegates for evidence rather than a verdict (verification commands and outcome, unverified items; reviews give `file:line` findings or `No findings`, or `No findings; unchecked: …` when a budget cut them short; a bare `No findings` after a forced wrap-up counts as incomplete coverage).

- Docs: the Codex setup shows an absolute-path config for the Codex desktop app, whose MCP servers start without Homebrew or nvm on `PATH`; a bare `pi-durateam` or `node` command never starts there and the session just has no Pi tools.

## 0.7.12 (2026-10-19)

- CI covers Pi 1.3.0 alongside legacy SDKs. Legacy npm installs pin their internal Pi packages to the matching release before tests, preventing incompatible newer Codemode dependencies; setup also verifies the SDK imports.
- Legacy CI SDK setup skips the SDK's development dependency graph, which npm 10 still resolves with `--omit=dev` and crashes on with `edgesOut`. Runtime dependencies and user installs are unchanged.
- Cross-process wait tests gate model replies until the wait reports progress, replacing fixed model delays that could expire during slow CI startup.
- Opt-in `PI_DELEGATE_FINISH_THINKING` (`xai/*:medium`, or a bare level for every model): once a run is asked to wrap up or its tools are removed, it continues at that lower thinking level, so a slow model's closing request does not run into the deadline with no answer. The next run starts at its own level.
- Opt-in `PI_DELEGATE_TOOL_CHOICE_NONE` (model patterns): once a run's tools are removed for its last turn, matching models are also sent `toolChoice: "none"`, so providers such as Antigravity refuse the tool calls some models make anyway. Off by default; some OpenAI-compatible endpoints reject `tool_choice` without tools.
- A run that ends without an answer (`aborted` or `error`, for example a model that keeps calling tools after they were removed at its turn limit) returns the latest substantial text it wrote along the way as `salvagedText`, instead of losing that work.
- `wait` for a result (`until: "settled"`/`"all_settled"`) without `timeoutMs` now lasts as long as `PI_DELEGATE_WAIT_MAX_MS` allows instead of 30 s, so callers on hosts that allow long tool calls stop polling; progress waits keep the 30 s default (capped at that limit). The review recipe no longer hard-codes 55 s.
- Coordinator plans accept a `prompt` sent to every member, so one question can go to several models with each member naming only its model; a member's own `prompt` is added after it. With a shared question, the default synthesis compares the independent answers (agreements, differences, and the evidence that decides each).
- `spawn_batch`: a task's own `prompt` is added after the batch `prompt` instead of replacing it, so shared instructions and each task's part combine.
- `PI_DELEGATE_WAIT_MAX_MS` raises the longest `wait` (default 55 s) for clients allowed longer tool calls, and `wait` sends progress notifications, so one wait can cover a run instead of many polls.
- Leaner results for the calling agent: compact JSON instead of indented; polls of running work show only notices raised during that wait and drop follow-up fields that only restate that it is running, and batch summaries drop a zero `pendingQuestions`; a long text written to `saveTo` comes back with a 160-character `preview` (also in coordinator `delegate_wait`); a session another process runs is marked `runningElsewhere`.
- Smaller tool definitions (about a quarter less): `run` and `spawn_batch` take the coordinator plan by reference to `spawn`'s schema instead of repeating it (still checked the same way), and tool descriptions count permitted MCP tools instead of naming each one (`init` and refusals list them).
- A durable task recovered in the background by another MCP process (for example after its window closed) is released once it settles, so the window that continues the work can `follow_up` or `forget` it instead of finding it held elsewhere.
- `wait` on a session that another MCP process is running now waits for its recorded result instead of failing at once.
- A durable task whose recovery stops (this server's policy now refuses it, such as a missing cwd or a tool no longer permitted, or it is past its recovery attempts) is recorded as finished with that error, so every window sees the error through `status`/`wait` and can `forget` it, instead of the task being held by whichever process claimed it or claimed again on every recovery tick.
- A durable run cancelled while its store is still opening is recorded as aborted and is not run again on recovery.
- `forget` deletes a stored durable task no process holds, finished or not, including after a load of it failed.
- A `wait` that was following a background recovery switches to the recorded result when that process hands the task back, instead of timing out on the discarded worker.
- `label` descriptions state that labels are never sent to the delegate.
- Fallback entries can name the thinking level their model runs at (`xai/*:high`); without one, the run's level carries over as before.
- A turn Pi begins after an abort was decided is no longer counted, so an aborted run reports the turns it actually used.
- The SDK link check treats a link it cannot resolve during concurrent starts as stale and relinks it atomically, instead of failing the start.
- Opt-in `PI_DELEGATE_ANSWER_GRACE=1`: a model that calls a tool on its tool-free last turn (the call fails without effect) gets one more tool-free turn to answer, once per run, instead of being aborted at `max_turns` with no answer. Off by default.
- Model fallback: after a provider error that outlasts Pi's retries, a run continues in the same session on the next model from `fallbackModels` (per call or batch) or `PI_DELEGATE_FALLBACK_MODELS`, skipping providers that already failed; patterns such as `xai/*` resolve at failure time. `init` shows what each entry resolves to.
- Coordinator `delegate_wait` accepts `until: "settled"` to return when any child settles (default stays `all_settled`), so a plan larger than the free slots can start its next task at once; see `docs/examples/coordinator-refill.js`. Coordinator tool parameters are published in their input form, so `delegate_wait` without `timeoutMs` uses its documented default instead of failing Codemode validation.
- Provider retry notices show a short summary of the error (a gateway's JSON body is reduced to its title or message, at most 200 characters) instead of the whole body; the final `error` keeps the full text.
- `spawn_batch` accepts a batch-level `prompt`, the default for tasks without their own (one review across several models). Coordinator tasks keep their default synthesis.
- Claude's local status line shows delegate model/thinking and state, with question priority and recent terminal details. Compact waits omit active-run partial prose and info notices while retaining questions, warnings/errors and terminal results; status and verbose diagnostics stay unchanged.
- Server instructions ask callers to show work type, actual model and thinking once per started/continued delegate, without repeating on polling. `run` and `follow_up` now include actual model/thinking in their compact receipts for Codex and Claude callers.
- `spawn_batch` also checks coordinator child attachments before starting any task, for both batch defaults and per-task plans.
- Coordinator plans accept `attachments`, as a plan default for every member or per member (`[]` for none), with the same secret-path and size checks as `spawn_batch`, checked when the coordinator starts. Scripts cannot attach files through `delegate_follow_up`.
- `resources` on `spawn`, `run`, `spawn_batch` and coordinator members: absolute paths of `contextFiles` (injected as project context) and `skills` (advertised with on-demand bodies; needs `read` or `bash`). Only the selected files are used; they pass the attachment size and secret-path checks, grant no tools, and durable tasks re-read them on recovery.
- While Pi compacts the context, `phase` is `compaction`, and verbose results include `contextUsage` (`tokens`, `contextWindow`, `percent`; null when the SDK cannot estimate yet).
- Coordinator codemode tools describe their result shapes, and new examples show tool discovery, an evidence ledger and revisiting it.
- Supports a managed Pi SDK install and clarifies delegate result fields.

## 0.7.11 (2026-10-07)

- Team members can select reviewed GitHub, Serena, browser and Exa tools through per-task `mcpServers` and exact `tools`. Host permissions still apply; server selection grants no tools by itself. Browser members can navigate/read/scroll/close, but cannot click, fill forms or execute JavaScript.
- `research: true` remains the Exa shortcut and merges without duplicate servers/tools. Forks and follow-ups preserve each member's grants without inheriting the parent's permissions.
- Coordinator requests can omit parent `prompt` and `tools` for the approved-plan strategy and `codemode`. The default synthesis stays concise while retaining material findings, disagreements, failed coverage and original report references.
- Optional `coordinator.saveDir` adds a unique, best-effort team report index with original/follow-up report references; it does not restore team execution. Optional integration setup, bilingual READMEs and the delegation skill document these workflows.

## 0.7.10 (2026-10-07)

- Pi's automatic retries of a failed provider request no longer spend turns: a request that failed twice before succeeding used one turn, not three, so a provider outage no longer shrinks the budget left for `follow_up`.
- A Gemini safety-filter notice delivered as an ordinary reply (as through Antigravity) is reported as `answerState: "narration"` by its exact opening, without the optional judge, instead of passing as a conclusion.
- In a coordinator script that dispatches and waits at once, a parameterless `delegate_wait` now includes children of a dispatch still starting; before, it could return at once with none.
- The coordinator docs state that children also keep running when the coordinator finishes without waiting for them.
- `follow_up` accepts explicit `maxTurns`/`maxToolCalls` to renew that budget for the new run; omitting them keeps the remaining quotas, counters and `usage` stay cumulative over the session, and durable recovery resumes from the run's budget baseline.
- The codemode coordinator's `delegate_follow_up` follows up an owned child with the same history, model and tool grants; with a plan `saveDir` each follow-up writes a new report while keeping the original, and `delegate_wait`/`delegate_get` return `nextAction` and follow-up readiness.
- README and the bundled skill describe the multi-provider Pi team entry points: a single delegate, `spawn_batch`, and the caller-planned coordinator.

## 0.7.9 (2026-10-07)

- Caller-planned codemode coordination: dispatch bounded read-only children, share a settled facts session with `forkFrom`, retain original reports and synthesize without copying each report through the caller. Coordination is memory-only; cancelling its parent leaves children running within their budgets.
- Optional `coordinator.research: true` grants the configured Exa search/fetch pair, with per-task opt-out and existing exact tool permissions. Three live review trials are documented; they do not establish accuracy or token savings.
- Protect `.env.*` variants, including `.env.example`, through direct access, attachments, saved-result paths, symlinks and recursive grep. File listings can still show names without reading contents.
- Retain queryable diagnostics when unload/forget executor cleanup fails; block follow-up with `cleanup_failed`. Native shutdown errors no longer prevent job cleanup, and failed directory removal releases ownership so the orphan sweep can retry.
- Correlate tool results only by SDK call ID instead of guessing between same-name parallel calls. Current SDK ordinary and nested events provide IDs.
- Use UUID temporary filenames for concurrent same-target result saves; reject non-directory `cwd` before launching.

## 0.7.8 (2026-10-07)

- `status`, `run` and single/batch `wait` include `touchedFiles` and `editWriteCount` for successful edit/write calls in the current run, including nested calls. This is an operation receipt, not a Git diff or test verification; read-only runs omit it.
- Receipts reset on accepted follow-ups, survive durable recovery and stay out of forked sessions. A follow-up refused during authentication preserves the previous receipt; legacy checkpoints do not infer it from cumulative history.

## 0.7.7 (2026-10-06)

- Wrap-up prompts respect the requested answer format and length, preserving concrete findings and important limitations without requiring extra sections.
- Batch `wait` summaries include `forkedFrom` for forked sessions; ordinary sessions omit it.
- The bundled skill explains when to fork a shared facts session for parallel questions and when to continue with `follow_up`.

## 0.7.6 (2026-10-06)

- `forkFrom` on `spawn`, `run` and `spawn_batch`: start independent tasks from a settled session's history, with fresh budgets and child-only usage. Omitted execution settings inherit from the parent and are revalidated. `forkedFrom` reports the source in results and session lists.
- Durable forks save their initial transcript before catalog publication and consume it atomically when creating the first task, so recovery also works before the first prompt. Existing recovery and ownership remain unchanged.
- Tested cross-model forks with Codex → DeepSeek and Gemini → Codex. Inherited history is still sent to the provider; cache savings depend on the provider.

## 0.7.5 (2026-10-06)

- Preserve exact MCP tool grants with Pi 1.0.4: codemode and tool search cannot inherit unnamed server or resource tools. Explicitly granted resource tools remain available.
- Support Pi 1.0.1 project MCP overrides for `enabled`, `exposure` and `toolExposure`, retaining the global transport and credential origin.
- A recovered assistant response cut off by the output limit is kept as a partial answer instead of being aborted or unnecessarily rerun. Newly accepted steering still takes precedence.
- A cancelled follow-up clears the previous run's completion metadata and cannot report a negative elapsed time. Failed recovery cleanup keeps ownership until storage has actually closed.
- `saveTo`/`saveDir` write to a temporary file beside the target and rename it into place, so a crash during the write never leaves a partial file.
- The READMEs state that only macOS and Linux are supported (session ids may contain `:`, the status line uses `ps`, and the SDK link uses a directory symlink).
- A background recovery that failed for a passing reason (an auth refresh, the runtime starting) kept the job's lock and a dead `error` worker in its process, so neither it nor another process retried the job until a restart. It now hands the job back with the attempt counted, and a later recovery tick retries it; only a job past `PI_DELEGATE_MAX_RECOVERY_ATTEMPTS` is kept and reported, as before. A job that failed is not reclaimed within the same recovery pass, so a passing failure cannot spend every attempt at once.

## 0.7.4 (2026-10-06)

- codemode without native MCP: naming `codemode` in `tools` (after authorizing it with `PI_DELEGATE_ALLOW_TOOLS`) lets the delegate write a script that calls its other tools, for example several reads at once, with only the script's output returned to the model. Nested calls are traced under the script and pass the same secret-path guard; Pi's model API stays off inside scripts.
- `PI_DELEGATE_DEFAULT_TOOLS` (comma list) sets the tools of a call that names none, for example `read,grep,find,ls,codemode`; each must be permitted.
- CI covers Pi 1.0.0 and 1.0.4.
- `maxToolCalls` on `spawn`, `run` and `spawn_batch` (batch default, per-task override): a cap on the delegate's own tool calls for the whole session. Models do not track their own calls, so at 75% of the cap the wrap-up reminder tells them the exact count, and at the cap the next turn has no tools and must answer. Calls inside a codemode script or MCP tool do not count; one turn's parallel calls can overshoot the cap. Reported in `limits.maxToolCalls`.
- A result saved with `saveTo`/`saveDir` that is 1500 characters or shorter is also returned inline: reading the file back would cost more than it saves.
- `answerState` is reported only for `done` runs; an aborted or failed run already says why it has no conclusion.

## 0.7.3 (2026-10-06)

- `saveTo` on `spawn`, `run` and `follow_up`, and `saveDir` on `spawn_batch`: when the run finishes as done, its final text is written to that file before the run is reported finished, and results show `savedTo`/`savedChars` instead of the text. Bad or secret paths are refused up front; a failed write keeps the text and adds `saveError`. `wait` and `status` stay read-only.
- A dangling symlink to a secret name (for example `result.md` -> a missing `.env`) passed the secret-path check, since only existing paths were resolved; writing through it created the secret file. Dangling links are now followed. This also covers the delegate's own file tools.
- A `follow_up` cancelled before it reached Pi still reported the previous run's text (and, with this release, its saved file and answer flag) as its own; they are cleared as soon as it is cancelled. A `follow_up` refused at authentication leaves the previous result as it was.
- `answerState` on finished results whose text is not a usable conclusion: `missing` (no text) and `partial` (cut off by the output limit) by rule; `narration` from the optional Jev judge (`PI_DELEGATE_JUDGE=jev`), reported only at probability 0.95 or more. See `bench/answer-state/README.md` for how far that is reliable.

## 0.7.2 (2026-10-06)

No change to the server's behaviour.

- Every test that runs the registry in-process retries its temporary-directory cleanup, since queued registry writes can land during it (seen once in CI as `ENOTEMPTY`).
- `bench/answer-state/`: an evaluation of Jev, a fast classification model, for telling a delegate's real conclusion from narration such as "Let me look at…". Ground truth was frozen before any Jev call; on a held-out set the frozen policy reported narration twice with one false alarm, so the feature is not shipped. Only aggregates are published; the texts stay private.

## 0.7.0 (2026-10-06)

- While a delegate runs, `status`, `wait` and batch summaries report `idleMs` (time since its last event; stream deltas, including reasoning, count) and `phase` (`model` while a model request is outstanding, `tool` while a tool runs, `agent` in between; neither while a question waits for an answer). Before, a delegate silent for minutes in one model turn looked the same as one making progress.
- `PI_DELEGATE_STALL_MS`, off by default: a run that produces no event for that long while waiting on the model ends as `termination.reason: "stalled"` and can be continued with `follow_up`. Pi never times out a silent request itself.
- `handoff read` no longer puts a resume hint such as `session_missing` into `followUpBlockedReason`, which takes only its documented values.

## 0.6.0 (2026-10-05)

- `run` returns the same compact result as `wait` by default: answer, state, errors, usage and continuation. Pass `verbose: true` for the full snapshot with configuration and the whole tool trace.
- `status`, `wait`, `sessions` and `run` report `remainingTurns`, `canFollowUp` and, when it cannot, `followUpBlockedReason` (`running`, `finalizing`, `turn_budget_exhausted`, `not_started`, `status_required`). `sessions` takes `cwd` to list one project's loaded and stored sessions. A handoff whose session has used all its turns says `status_then_spawn`.
- A symlink named like a secret (`.env`, `.ssh`, ...) pointing to an ordinary filename was not refused; both the path as given and its target are now checked.
- Native MCP tools that registered after the tools were removed for the last turn reappeared on that turn; they stay removed.
- `PiWorker` keeps each run's timers, wrap-up flags, provider error, cancellation and completion in its own `WorkerRun`, so callbacks of an earlier run cannot change a later one. This also fixes three failures: a failed task creation left the worker counting as active; a failed checkpoint save during cancellation left the SDK running; a failed final catalog write made the completion promise reject (the answer is now kept and the error shown).
- READMEs and the skill no longer promise that a delegate always answers: the last turn has no tools, but a provider error or a crash can still end a run without one.

## 0.5.0 (2026-10-05)

From real use as a code reviewer. A gpt-6-astra design review and a gpt-6.1-sol code review shaped it.

- The session's last turn has no tools. At the end of the turn before it, the tools are removed and the delegate is told to answer, so a model that ignores the wrap-up reminders still ends with an answer instead of being aborted at the turn limit with nothing to show. A run that starts with one turn left starts without tools.
- `attachments` on `spawn`, `run`, `follow_up` and `spawn_batch` (batch-wide or per task, `[]` for none) takes absolute paths of text files. The server appends them to the prompt, so a caller can pass a diff from its scratchpad without copying it into its own output. At most 20 files, 256 KiB each, 1 MiB in total; UTF-8 text only. Secret paths are refused, also through symlinks. Durable sessions store the expanded prompt, so recovery never reads the files again.
- `models` returns `thinkingLevels`, the levels each listed reasoning model accepts, and a refused `thinking` level now says which levels the model supports. Validation follows Pi's own rules: an unmapped level up to `high` was wrongly refused, and `xhigh`/`max` were wrongly accepted for models without a level map.
- Finished results (`status`, `wait`, batch summaries) carry `usage`: input, output and cache tokens and the cost by Pi's model prices, for the whole session including follow-ups.
- Pi's `auth.json` in a custom `PI_CODING_AGENT_DIR` is treated as a secret path, both for attachments and for the delegate's own file tools. Before, only `~/.pi/agent/auth.json` was.

## 0.4.4 (2026-10-04)

- Add `nextAction` (`wait`, `answer`, `finish`) to spawn, follow-up, status and wait responses, including per-session and top-level batch spawn/wait guidance. Keep existing `next`; `finish` means the run ended, not that it succeeded.
- Single-session `wait` omits traces and diagnostic metadata by default, retaining results, questions, notices, errors, termination and progress counts. `verbose: true` still returns the full snapshot; `status` remains diagnostic and batch waits remain summaries.
- Spawn, status and follow-up now use wait's state rule: a terminal worker still submitting its final result or cleaning up cancellation remains `running` to callers until that work ends.

## 0.4.3 (2026-10-04)

- Add official MCP Registry metadata (`mcpName` and packaged `server.json`). No runtime logic changes.

## 0.4.2 (2026-10-04)

- Publish the portable Agent Skill in the npm package to guide use of an already-connected MCP server.
- Simplify the English and Chinese READMEs and add optional skill installation instructions. No runtime logic changes.

## 0.4.1 (2026-10-04)

From a gpt-6.1-sol review of 0.4.0.

- The time-budget wrap-up steer could land while the delegate was writing its final answer, which made Pi take one more turn after it; that turn could replace the answer or run into the deadline. Now 2/3 of the time budget only marks the run, and the steer is sent at the end of the next turn that called tools.
- An `abort` during a `follow_up`'s provider authentication, followed at once by another `follow_up`, let both reach Pi: the first saw the second's `starting` state and did not know it had been cancelled. A superseded start now stops after authentication.

## 0.4.0 (2026-10-04)

First version meant for everyday use. 0.3.9 was never tagged; its changes are listed here.

- The wrap-up steer is also sent at 75% of the time budget when that comes before 75% of the turns, and only while the delegate is still calling tools. Before, a slow model (large context, high thinking) could hit the deadline with no answer at all, because it never reached the turn reminder. At most one wrap-up steer is sent per run.

- Cancelling a delegate during OAuth refresh or task creation no longer starts a model request afterward. Durable cancellation is committed as the final result.
- `wait` reports completion after the worker finishes committing its result. A timeout during finalization stays `running`, including batch `pending`/`continueIds`, so immediate `follow_up` works after a settled result.
- `forget` checks and disposes the worker obtained after a pending lazy load, awaits native MCP shutdown before deletion, and refuses active work. A concurrent `follow_up` cannot execute on a worker already forgotten or unloaded.
- The 75% turn-budget reminder permits essential verification and reserves a final-answer turn, instead of forbidding all further tools. The hard turn limit is unchanged.

## 0.3.8 (2026-10-04)

- `resolve` and `forget` yielded once before looking up a session even when nothing was unloading. History eviction running in that gap left this process holding the session's lock with no worker, so the call reported `Unknown sessionId`. `forget` during a load in this process failed the same way; it now waits for the load.
- `spawn_batch` with `durable: true` and `retentionDays` rejected the whole batch when a task set `durable: false`, because that task still inherited `retentionDays`. The batch's `retentionDays` now goes only to its durable tasks, and setting it on a batch with no durable task is still refused.
- `Unknown sessionId` also names the other way a memory session disappears: once finished, it is dropped after `PI_DELEGATE_HISTORY` (default 50) newer sessions.
- The concurrent `follow_up` test asserts that exactly one starts, the other is refused as running, and only one turn is added.

## 0.3.7 (2026-10-04)

- Recovery could claim a durable job that its owner finished and released between recovery's scan and its lock, holding a finished session and counting an attempt. It now re-checks `finished_at` after locking.
- Two calls that loaded the same stored session at once (for example two `follow_up`s) could fail the second with `Unknown sessionId`.
- The `handoff.sqlite` migration runs in one write transaction, so two MCP processes opening an old file together no longer fail with `duplicate column name: seq`. Old notes saved in the same millisecond are ordered deterministically, by `saved_at` and then by row order; the true order among them cannot be recovered.
- `handoff`'s `cwd` description says that `save` needs the session's own cwd.

## 0.3.6 (2026-10-04)

- `handoff save` refuses a session whose working directory is not the note's `cwd`, so a note for one repository cannot point a new window at another repository's session.
- `handoff.sqlite` created by the first handoff commit, without the `seq` column, is migrated when opened.
- `handoff` no longer promises that the reading window itself resumes a released session: any running MCP process may claim it first.

## 0.3.5 (2026-10-04)

- `handoff` tool: `save` records which Pi session a repository's work is in, with the calling agent's goal, completed and next; `read` returns the newest note (or a named one) for a new Claude/Codex window, with a `resumeHint` computed from the session's live state. Notes live in a separate `handoff.sqlite`; reading never claims, loads, locks or recovers a session, and a note's recorded start time keeps a reused session id from being mistaken for the original.
- Servers look for abandoned durable delegates every 30 seconds (`PI_DELEGATE_RECOVERY_INTERVAL_MS`), and when a caller asks for one waiting for recovery. Before, a delegate whose owner exited while this server was idle waited for the next restart.
- A recovery claim that succeeded just as shutdown began registered its worker anyway; it is now handed back (lock released, attempt not counted).
- A `run` whose caller had already cancelled, or cancelled during start, still prompted Pi before being aborted. Cancellation is now bound as soon as the worker exists, so such a run never starts.
- `init` fails with the per-provider reasons when every provider in scope has failing credentials, instead of reporting ok with no usable model.
- CI runs on Pi 1.0.0 and 1.0.2, each on Node 22 and 24.

## 0.3.4 (2026-10-04)

- `spawn_batch` checks every task before starting any: the model it will really use, including Pi's own default, thinking support and provider credentials. A bad task no longer leaves its siblings running.
- `models` leaves out providers whose credentials fail, like `init` and `spawn`, reports them under `failingProviders`, and `defaultUsable` accounts for them.
- Batch `wait` returns `continueIds`: every session not finished, including those waiting for an answer. Waiting again on `pending` alone dropped a session once its question was answered.
- Recovery that retried after a busy lock reused the capacity and shutdown state from before its wait, so new work started meanwhile could push it past `PI_DELEGATE_MAX_CONCURRENT`, and it could still register work after shutdown began. Each claim attempt now reads both afresh.
- `models` resolves the default the way `spawn` does, so a short id such as `grok-4.7` is no longer reported as unusable.
- The claim-race test's claimer processes no longer fall through into the parent flow.
- `spawn_batch` refuses a task when no model is named anywhere (no `model`, no `PI_DELEGATE_MODEL`, no Pi default), since Pi would only choose one after the siblings started.
- A provider named like an `Object.prototype` member is no longer treated as failing.
- Builds against Pi 1.0.2, whose pi-ai types differ from the pi-ai Pi Durable pins; the SDK runtime is passed to Pi Durable through an explicit cast at that boundary.

## 0.3.3 (2026-10-04)

- `wait` takes `until: "settled"` to return only when a delegate finishes or asks a question, so one loop gets the result without waking on every tool call.
- `wait` takes `sessionIds` to wait on several delegates, such as a `spawn_batch`: it returns when any settles (`settled`) or all do (`all_settled`), with settled and pending ids and a short summary per session that includes the final text of finished ones.
- `spawn_batch` returns `sessionIds` and points to `wait` instead of polling `sessions`; batch `wait` summaries include pending questions, so `answer` needs no extra `status`.
- Errors say why a session is unavailable: unknown (memory-only sessions end with their process), running or loaded in another process, or waiting for recovery. `steer` on a finished session points to `follow_up`.
- `models` reports `defaultModel`, the model a spawn without `model` gets, and whether it is usable.
- `spawn` and `follow_up` results say how to collect the answer (`next`: wait with `until: "settled"`).
- `models` returns `LIST_CAP` (60) models per page by default instead of 200, with a note when more match.
- Two processes claiming the same abandoned job at the same instant could both back off and leave it unclaimed until something else triggered recovery: each held a shared lock while the other tried to upgrade. A claim that finds a busy lock and claims nothing now takes one jittered second look; lazy loading does the same. Measured: simultaneous claims left the job unclaimed in 54 of 60 rounds before, 0 of 60 after.

## 0.3.2 (2026-10-04)

- Make `init` optional setup/auth diagnostics; tools work directly after connection, with short server and agent instructions.
- Validate Pi's configured default model against the same delegate allowlist, denylist and project scope as an explicit model, before a model request.
- Return pending questions promptly from `wait`, preserving background execution and cancellation behavior.
- Advertise tool read/mutation annotations without changing client approval policy.
- Extract a protocol-independent execution core; existing MCP tools preserve their schemas and behavior, with shared-state and cancellation/progress regressions.
- Persist the model actually selected by Pi when a caller uses its configured default, so unfinished tasks recover with a resolvable model ID.
- Recover exhausted deadlines and turn budgets without provider authentication; a saved final answer still takes precedence.
- Reclaim orphan job directories left by interrupted deletion before applying storage pressure, protecting active owners and otherwise retainable history.
- Reject an existing metadata table with a missing ownership protocol; initialize new metadata and its protocol in one transaction.
- Delegates are in memory only by default; pass `durable: true` to save, recover and keep one.
- `retentionDays` (1-365) on `spawn`, `run` and `spawn_batch` sets how long a durable delegate is kept; `PI_DELEGATE_RETENTION_DAYS` remains the default.
- The final state of a finished durable delegate is recorded in the catalog, so any process can read it with `status` or `wait` without loading it, even while another process has it loaded. Only `follow_up` takes ownership.
- Session ids of durable delegates are unique in the catalog, so two processes spawning the same id at once cannot both succeed.
- A finished delegate's completion and final state are recorded in one statement; a crash in between leaves it unfinished for recovery instead of showing a previous run's state.
- The wall-clock limit applies to each run (spawn or follow_up); turns stay cumulative. Durable sessions kept for days can be followed up.
- Default retention is fixed when a durable delegate is created, so processes with different defaults agree.
- Over the storage limit, finished delegates loaded in this process are unloaded so they can be deleted. The limit covers job stores, not the catalog.
- The secret path guard resolves symlinks in the nearest existing parent, so a new file under a symlink to a secret directory is blocked.
- An existing catalog's ownership protocol is checked before its schema is migrated.
- `PiWorker` defaults to non-durable, matching MCP callers; workers loaded from the catalog are always durable.
- A delegate aborted outside a run (a recovered task already past its budget) records when it finished.
- A catalog that already holds duplicate session ids still starts, with a warning, and stays readable, but refuses new durable delegates until the duplicates are forgotten, so the race cannot recur.
- Provider credentials are checked when a run is about to call the model (spawn, follow_up, recovery with work left), not when a recovery only records an answer already given. A refused follow_up leaves the session unchanged.
- abort is refused for a finished session instead of changing its state in memory only.
- elapsedMs stops at the finish of a run.

## 0.3.0

- Initialize Pi HTTP networking in SDK hosts and test compressed TLS responses.
- Cover retention timestamp changes between scanning and acquiring ownership.

- Match staged nested results by parent relationships, including deeper nesting, without relying on tool-call ID prefixes.
- Add an isolated checkpoint benchmark using the real DurableJob and SQLite commit path.
- Own durable stores with kernel-released SQLite locks instead of PIDs: reused PIDs no longer block recovery, and stopped or hung owners are never taken over.
- Move durable state to ownership protocol 2 under `durable/v2/`, isolated from older builds that may still be running; the catalog records and checks its protocol.
- Stop resuming a task after `PI_DELEGATE_MAX_RECOVERY_ATTEMPTS` claims without progress (default 3), so a task that crashes its host cannot crash every host.
- Keep lock files as tombstones after `forget`, so no open lock file is ever deleted.
- Add `durable: false` to `spawn`, `run` and `spawn_batch`: memory-only delegates that write nothing and end with the process.
- Retain finished durable delegates for `PI_DELEGATE_RETENTION_DAYS` (default 7) under a `PI_DELEGATE_STORAGE_LIMIT_MB` cap (default 1024); unfinished delegates are never deleted.
- History eviction now only unloads from memory; finished delegates stay on disk, are listed under `stored`, and load on first use by id.
- Startup recovery resumes only unfinished delegates instead of loading every finished one.
- `status` and `wait` are compact by default: the last 5 tool calls with shortened arguments, `toolCallCount`, and the newest notices. `verbose: true` returns everything.
- Record Pi's automatic provider retries as notices, and say in `error` when a run failed after them.
- `init` resolves each provider's credentials, refreshing OAuth tokens that would expire mid-run, reports failures under `failingProviders`, and stops offering their models; spawning one fails before anything starts.
- `grep` finds ripgrep in Pi's tool directory before PATH, and reports a missing one clearly in `init` and in the tool result.

## 0.2.0

- Add independent `nativeMcp` and explicit `mcpServers` selection to single and batch tasks.
- Reuse the server tool allowlist and Pi SDK restrictions for direct and nested MCP tools.
- Persist nested call intent and results; preserve completed child results after script interruption.
- Close native MCP transports on forget and shutdown; reconnect on recovery.
- Add native direct, codemode, deferred, batch, permission, and crash integration tests.

## 0.1.0

Initial durable task edition, based on pi-delegate-mcp.

- Persist SDK conversations, worker state, results, and pending steering with Pi Durable 1.0.
- Recover abandoned tasks using SQLite ownership claims across MCP processes.
- Commit the current task pointer atomically with task creation, including follow-ups.
- Retain recovery steering until its user message is committed with the updated queue.
- Stop SDK execution on suspension while recording tools until idle, then save and close.
- Remove temporary tool result copies once their transcript messages are committed.
- Link to the global Pi SDK and report the loaded SDK version and path through init.
- Add offline crash, recovery, suspension, follow-up, and awaited tool barrier tests.
