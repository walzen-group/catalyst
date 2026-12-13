// Arg parsing, verb routing, JSON in / JSON out.
// Behavior contract: .cortex/plans/2026-08-01-dispatch-tool/01-tool-interface.md

import { readFileSync } from 'node:fs';
import { modelTail, validateDispatchInput } from './schema.mjs';
import { styleArgs } from './launch.mjs';
import { preflight, requireCortexDoc } from './preflight.mjs';
import { CATALOG_CLIS, loadCatalog } from './models.mjs';
import { fetchRoster, herdrRun, parseReply } from './herdr.mjs';
import { runDispatch as runDispatchPlan } from './dispatch.mjs';
import { steerAgent } from './steer.mjs';
import { readStatus } from './status.mjs';
import { formatHandback, validateHandback, gateInFlightWorkers } from './handback.mjs';
import { findDispatchForCaller, findDispatcherForCaller, listResultIds, loadResult } from './result.mjs';

const USAGE = `c2d — deterministic herdr launch wrapper

Usage:
  c2d dispatch [--dry-run]                       (input JSON on stdin)
  c2d steer --agent <name|dispatcher> --text <string>
                             [--expect <keyword>] [--wake-timeout <ms>]
  c2d steer --agent <name|dispatcher> --file <.cortex path>
                             [--expect <keyword>] [--wake-timeout <ms>]
  c2d handback --agent <name|dispatcher> --file <.cortex path>
                             [--expect <keyword>] [--wake-timeout <ms>]
                             [--allow-in-flight true]
  c2d status [--dispatch-id <id> | --agents <a,b,...>]
                              [--shared-checkout <path>]

dispatch reads its input JSON document on stdin only. Pipe it inline (a heredoc
at the call site); to reference a plan or spec doc, use brief.spec_path inside
the input. There is no --file and no positional input argument for dispatch.

steer takes its input one of two ways, named by the flag itself, exactly one per
call: an inline directive on --text, or a --file path that must be a cortex
plan/spec doc under a .cortex/ tree — a preplanned task document, never a /tmp or
other path. Passing both, or neither, is refused.

dispatch  launch a wave: every agent verified live in its cwd, on the brief
          delivered, with a wake armed. The result document goes to stdout.
steer     re-prompt one running agent. Reads before it sends, returns a
          pending question instead of answering it, refuses a composer holding
          text it cannot attribute to its own delivery ledger, and arms a settle
          wake so the re-prompted agent is never left unwatched.
handback  validate a structured meta hand-back (files_changed, diffs_per_worker,
          gate_evidence, whole_change_output, deliverable_paths) read from a
          .cortex JSON --file, then deliver it through the steer path. Each
          required field is refused by name when missing or empty; gate_evidence
          must reference an existing artifact. Delivery is refused while a
          worker of the caller's own dispatch reads in flight (working or
          blocked) on the live roster: never retire with a worker still in
          flight. A wave that genuinely cannot finish delivers under
          --allow-in-flight true, which records the exception in the delivered
          text.
  status    classify a roster's health: healthy, UNWATCHED, UNBRIEFED META,
          META QUIESCENT, or META RETIRED EARLY. Detection only.

Options:
  --file <path>          steer: file-mode input; refused unless the path is a
                         cortex plan/spec doc under a .cortex/ tree
  --dry-run              dispatch: validate and print the launch plan, launch nothing
  --agent <name>         steer, handback: the agent to re-prompt. "dispatcher"
                         resolves to the session that launched the caller, read
                         from the caller pane's dispatch record. A name whose
                         live cwd lies outside the recorded dispatcher's cwd
                         is refused unless the caller launched it or shares
                         its dispatch
  --text <string>        steer: the directive to send inline
  --expect <keyword>     steer: grep the post-send read, reported not gated
  --wake-timeout <ms>    steer: settle-wake timeout to arm (default 900000)
  --dispatch-id <id>     status: check exactly the agents of a recorded dispatch
  --agents <a,b>         status: check these names; bare checks the whole roster
  --shared-checkout <p>  status: also report git status --short of <p>
  --help                 print this text

Exit 0 when the verb did what it was asked; 1 on any refusal or failure.
status exits 0 whenever it could read the roster: the classification is in the
document, not the exit code.

Test seam: set CATALYST_DISPATCH_ROSTER_JSON to a file path to read the agent
roster from it instead of herdr. Test-only; not a workflow feature.
`;

function emit(out, document) {
  out.write(`${JSON.stringify(document, null, 2)}\n`);
}

function failed(out, failures) {
  emit(out, { status: 'failed', failures });
  return 1;
}

async function readStdin(stdin) {
  const chunks = [];
  for await (const chunk of stdin) chunks.push(chunk);
  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8');
}

const DISPATCH_FILE_REMOVED = 'dispatch reads its input on stdin only; --file was removed. Pipe the JSON inline (a heredoc at the call site). To reference a plan or spec doc, use brief.spec_path inside the input.';

function parseDispatchArgs(args) {
  const parsed = { dryRun: false };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--dry-run') {
      parsed.dryRun = true;
    } else if (arg === '--file') {
      return { error: DISPATCH_FILE_REMOVED };
    } else if (arg === '--help' || arg === '-h') {
      return { help: true };
    } else if (arg.startsWith('--')) {
      return { error: `${arg}: unknown option` };
    } else {
      return {
        error: `${arg}: unexpected positional argument; dispatch input comes on stdin`,
      };
    }
  }
  return { value: parsed };
}

function launchPlan(input) {
  return {
    status: 'ok',
    mode: 'dry-run',
    dispatch_id: input.dispatch_id,
    workspace: input.workspace ?? null,
    heartbeat_ms: input.heartbeat_ms,
    on_failure: input.on_failure,
    agents: input.agents.map((agent) => {
      const tail = modelTail(agent);
      const launchArgs = [...tail, ...styleArgs(agent)];
      return {
        name: agent.name,
        cwd: agent.cwd,
        cli: agent.cli,
        model: agent.model,
        effort: agent.effort ?? null,
        thinking: agent.thinking ?? null,
        focus: agent.focus,
        kind: agent.kind,
        style_file: agent.style_file ?? null,
        brief_mode: agent.brief.mode,
        spec_path: agent.brief.spec_path ?? null,
        launch_args: launchArgs,
        model_tail: tail.join(' '),
      };
    }),
  };
}

async function runDispatch(args, io) {
  const { out } = io;
  const parsedArgs = parseDispatchArgs(args);
  if (parsedArgs.help) { out.write(USAGE); return 0; }
  if (parsedArgs.error) return failed(out, [parsedArgs.error]);
  const { dryRun } = parsedArgs.value;

  // One input mode: the inline JSON document on stdin. stdin is read only when it
  // is not a TTY, so dispatch never blocks on a terminal that will never send input.
  let stdinText = '';
  if (!(io.stdin && io.stdin.isTTY)) {
    try {
      stdinText = await readStdin(io.stdin);
    } catch (error) {
      return failed(out, [`input: ${error.message}`]);
    }
  }
  if (stdinText.trim() === '') {
    return failed(out, ['dispatch: no input; pipe the JSON document on stdin']);
  }
  const text = stdinText;

  let raw;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return failed(out, [`input: strict JSON parse error: ${error.message}`]);
  }

  const schema = validateDispatchInput(raw);
  if (!schema.ok) return failed(out, schema.errors);

  const rosterJson = process.env.CATALYST_DISPATCH_ROSTER_JSON ?? null;
  let roster;
  try {
    roster = rosterJson === null
      ? (io.fetchRoster ?? fetchRoster)()
      : JSON.parse(readFileSync(rosterJson, 'utf8'));
  } catch (error) {
    const detail = error?.herdrError ? JSON.stringify(error.toJSON()) : error.message;
    return failed(out, [`roster: ${detail}`]);
  }

  // Machine truth for model ids, read once per dispatch for each CLI with a
  // catalog (omp, pi) that an agent on the call uses; a missing binary leaves
  // that CLI's models unchecked.
  const catalogs = {};
  for (const cli of CATALOG_CLIS) {
    if (schema.value.agents.some((agent) => agent.cli === cli)) catalogs[cli] = loadCatalog({ cli });
  }
  const gate = preflight(schema.value, roster, { catalogs });
  if (!gate.ok) return failed(out, gate.failures);

  if (dryRun) {
    emit(out, launchPlan(schema.value));
    return 0;
  }

  const { document } = runDispatchPlan(schema.value, { env: process.env });
  emit(out, document);
  return document.status === 'ok' ? 0 : 1;
}

const DISPATCHER = 'dispatcher';

function nested(a, b) {
  const within = (inner, outer) => inner === outer || inner.startsWith(outer.endsWith('/') ? outer : `${outer}/`);
  return within(a, b) || within(b, a);
}

/** Whether `name` was launched by the caller, or shares its dispatch record. */
function sameEffort(name, found, env) {
  const own = loadResult(found.dispatch_id, env);
  if ((own?.agents ?? []).some((agent) => agent?.name === name)) return true;
  const paneId = env.HERDR_PANE_ID ?? null;
  const tabId = env.HERDR_TAB_ID ?? null;
  return listResultIds(env).some((id) => {
    const doc = loadResult(id, env);
    const launchedHere = (paneId !== null && doc?.caller?.pane_id === paneId)
      || (tabId !== null && doc?.caller?.tab_id === tabId);
    return launchedHere && (doc.agents ?? []).some((agent) => agent?.name === name);
  });
}

/**
 * The roster name a steer or hand-back goes to. `dispatcher` resolves to the
 * caller's recorded dispatcher; a literal naming a live session in another
 * effort's cwd is refused with the dispatcher named (incident
 * 2026-10-28-orchestrator-name-taken-handback-misroute).
 */
function resolveRecipient(verb, requested, env, options) {
  const found = findDispatcherForCaller(env);
  if (requested === DISPATCHER) {
    if (found?.caller) return { ok: true, name: found.caller.name };
    const pane = env.HERDR_PANE_ID ?? env.HERDR_TAB_ID ?? null;
    const where = pane === null
      ? 'this session runs outside herdr (no HERDR_PANE_ID or HERDR_TAB_ID)'
      : found === null
        ? `no dispatch record holds an agent in pane ${pane}`
        : `dispatch ${found.dispatch_id} holds pane ${pane} but recorded no dispatcher`;
    return {
      ok: false,
      reason: `${verb}: --agent dispatcher cannot resolve: ${where}. Address the roster name your brief gives, or write the hand-back to the effort's .cortex/reports/handbacks/ and report the unresolved target`,
    };
  }

  const caller = found?.caller ?? null;
  if (caller === null || typeof caller.cwd !== 'string' || requested === caller.name) return { ok: true, name: requested };
  if (sameEffort(requested, found, env)) return { ok: true, name: requested };
  const run = herdrRun(['agent', 'get', requested], options);
  const cwd = run.status === 0 ? parseReply(run.stdout)?.result?.agent?.cwd : null;
  if (typeof cwd === 'string' && cwd !== '' && !nested(cwd, caller.cwd)) {
    return {
      ok: false,
      reason: `${verb}: --agent ${requested} is a live session in ${cwd}, outside this effort: dispatch ${found.dispatch_id} was launched by ${caller.name} in ${caller.cwd}. Re-run with --agent dispatcher (resolves to ${caller.name})`,
    };
  }
  return { ok: true, name: requested };
}

/** Flag parsing for the two handle-driven verbs. */
function parseFlags(args, spec) {
  const parsed = {};
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--help' || arg === '-h') return { help: true };
    if (!arg.startsWith('--')) return { error: `${arg}: unexpected argument` };
    const key = arg.slice(2);
    if (!spec.includes(key)) return { error: `${arg}: unknown option` };
    i += 1;
    if (i >= args.length) return { error: `${arg}: needs a value` };
    parsed[key] = args[i];
  }
  return { value: parsed };
}

function runSteer(args, io) {
  const { out } = io;
  const parsed = parseFlags(args, ['agent', 'text', 'file', 'expect', 'wake-timeout']);
  if (parsed.help) { out.write(USAGE); return 0; }
  if (parsed.error) return failed(out, [parsed.error]);
  const flags = parsed.value;
  if (!flags.agent) return failed(out, ['steer: --agent <name> is required']);

  // Two input modes, named by the flag itself, exactly one per call: an inline
  // directive on --text, or a --file path that must be a cortex plan/spec doc.
  const hasText = flags.text !== undefined;
  const hasFile = flags.file !== undefined;
  if (hasText && hasFile) {
    return failed(out, ['steer: name --text (inline) or --file (a .cortex doc), not both']);
  }
  if (!hasText && !hasFile) {
    return failed(out, ['steer: name --text (inline) or --file (a .cortex doc)']);
  }

  let text;
  if (hasText) {
    text = flags.text;
  } else {
    const gate = requireCortexDoc(flags.file);
    if (!gate.ok) return failed(out, [`steer: --file: ${gate.reason}`]);
    try {
      text = readFileSync(flags.file, 'utf8');
    } catch (error) {
      return failed(out, [`steer: --file: ${error.message}`]);
    }
  }

  let wakeTimeoutMs;
  if (flags['wake-timeout'] !== undefined) {
    wakeTimeoutMs = Number(flags['wake-timeout']);
    if (!Number.isFinite(wakeTimeoutMs) || wakeTimeoutMs <= 0) {
      return failed(out, ['steer: --wake-timeout must be a positive number of milliseconds']);
    }
  }

  const env = io.env ?? process.env;
  const recipient = resolveRecipient('steer', flags.agent, env, io.options);
  if (!recipient.ok) return failed(out, [recipient.reason]);

  const document = steerAgent({
    agent: recipient.name,
    text,
    expect: flags.expect ?? null,
    ...(wakeTimeoutMs !== undefined ? { wakeTimeoutMs } : {}),
    env,
    ...(io.options ? { options: io.options } : {}),
  });
  emit(out, document);
  return document.status === 'ok' || document.status === 'skipped' ? 0 : 1;
}

function runHandback(args, io) {
  const { out } = io;
  const parsed = parseFlags(args, ['agent', 'file', 'expect', 'wake-timeout', 'allow-in-flight']);
  if (parsed.help) { out.write(USAGE); return 0; }
  if (parsed.error) return failed(out, [parsed.error]);
  const flags = parsed.value;
  if (!flags.agent) return failed(out, ['handback: --agent <name> is required']);
  if (flags.file === undefined) return failed(out, ['handback: --file <.cortex path> is required']);
  const allowInFlight = flags['allow-in-flight'] ?? null;
  if (allowInFlight !== null && allowInFlight !== 'true') {
    return failed(out, [`handback: --allow-in-flight takes the value true (got "${allowInFlight}")`]);
  }

  const gate = requireCortexDoc(flags.file);
  if (!gate.ok) return failed(out, [`handback: --file: ${gate.reason}`]);

  let raw;
  try {
    raw = JSON.parse(readFileSync(flags.file, 'utf8'));
  } catch (error) {
    return failed(out, [`handback: --file: strict JSON parse error: ${error.message}`]);
  }

  const validated = validateHandback(raw);
  if (!validated.ok) return failed(out, validated.errors);

  const recipient = resolveRecipient('handback', flags.agent, io.env ?? process.env, io.options);
  if (!recipient.ok) return failed(out, [recipient.reason]);

  // Retirement gate: never deliver a hand-back while a worker of the caller's
  // own dispatch is still in flight (catalyst-v2-running-a-meta-agent). The
  // caller's dispatch is attributed from its herdr pane against the persisted
  // dispatch results, and each recorded agent's live state is read at the
  // delivery moment, so the gate fires on the same reading the orchestrator
  // would run. Unattributable (no herdr ids, no matching record): the gate
  // notes that it could not run rather than blocking a legitimate delivery.
  const env = io.env ?? process.env;
  const handbackGate = {
    dispatch_id: null,
    attributed: false,
    workers_in_flight: [],
    overridden: false,
    note: null,
  };
  if (env.HERDR_PANE_ID !== undefined || env.HERDR_TAB_ID !== undefined) {
    const found = findDispatchForCaller(env);
    if (found !== null) {
      handbackGate.dispatch_id = found.dispatch_id;
      handbackGate.attributed = true;
      const statusDoc = readStatus({ dispatchId: found.dispatch_id, env, options: io.options });
      if (statusDoc.classification === 'UNREADABLE') {
        handbackGate.note = `the roster did not answer (${statusDoc.reason}); the gate could not confirm every worker settled`;
        if (allowInFlight !== 'true') {
          return failed(out, ['handback: the retirement gate could not run because the roster did not answer. Re-run once herdr answers; when a wave genuinely cannot finish, re-run with --allow-in-flight true and name every worker and why it stopped in the payload']);
        }
      } else {
        handbackGate.workers_in_flight = gateInFlightWorkers(statusDoc.agents);
        if (handbackGate.workers_in_flight.length > 0 && allowInFlight !== 'true') {
          const names = handbackGate.workers_in_flight.map((w) => `${w.name} (${w.status})`).join(', ');
          return failed(out, [`handback: refusing delivery while ${names} ${handbackGate.workers_in_flight.length === 1 ? 'is' : 'are'} still in flight: never retire with a worker in flight. Run c2d status and account for every agent — verify each or re-arm a wait on it — then re-run; when a wave genuinely cannot finish, re-run with --allow-in-flight true and name every worker and why it stopped in the payload`]);
        }
      }
    }
  }
  if (allowInFlight === 'true' && (handbackGate.workers_in_flight.length > 0 || handbackGate.note !== null)) {
    handbackGate.overridden = true;
  }
  if (!handbackGate.attributed && handbackGate.dispatch_id === null) {
    handbackGate.note = 'no dispatch record matched the caller pane; the in-flight gate could not attribute workers to this hand-back';
  }

  // On a valid payload, deliver through the steer path: composer-hold refusal,
  // attribution, and consumption checks all still apply. The A2A: attribution
  // rides in the formatted text; an overridden gate stays visible in it.
  const text = formatHandback(validated.value);
  let delivered = text;
  if (handbackGate.overridden) {
    const names = handbackGate.workers_in_flight.length > 0
      ? handbackGate.workers_in_flight.map((w) => `${w.name} (${w.status})`).join(', ')
      : 'workers whose state the roster could not confirm';
    delivered = `${text}\n\nHAND-BACK DELIVERED WITH WORKERS IN FLIGHT: ${names}. The payload names every worker and why the wave stopped.`;
  }

  let wakeTimeoutMs;
  if (flags['wake-timeout'] !== undefined) {
    wakeTimeoutMs = Number(flags['wake-timeout']);
    if (!Number.isFinite(wakeTimeoutMs) || wakeTimeoutMs <= 0) {
      return failed(out, ['handback: --wake-timeout must be a positive number of milliseconds']);
    }
  }

  const document = steerAgent({
    agent: recipient.name,
    text: delivered,
    expect: flags.expect ?? null,
    ...(wakeTimeoutMs !== undefined ? { wakeTimeoutMs } : {}),
    env,
    ...(io.options ? { options: io.options } : {}),
  });
  emit(out, { ...document, handback_gate: handbackGate });
  return document.status === 'ok' || document.status === 'skipped' ? 0 : 1;
}

function runStatus(args, io) {
  const { out } = io;
  const parsed = parseFlags(args, ['dispatch-id', 'agents', 'shared-checkout']);
  if (parsed.help) { out.write(USAGE); return 0; }
  if (parsed.error) return failed(out, [parsed.error]);
  const flags = parsed.value;
  if (flags['dispatch-id'] && flags.agents) {
    return failed(out, ['status: name either --dispatch-id or --agents, not both']);
  }

  const document = readStatus({
    dispatchId: flags['dispatch-id'] ?? null,
    names: flags.agents ? flags.agents.split(',').map((name) => name.trim()).filter(Boolean) : null,
    sharedCheckout: flags['shared-checkout'] ?? null,
    env: process.env,
  });
  emit(out, document);
  return document.classification === 'UNREADABLE' ? 1 : 0;
}

export async function main(argv, io = {}) {
  const resolved = {
    out: io.out ?? process.stdout,
    err: io.err ?? process.stderr,
    stdin: io.stdin ?? process.stdin,
    fetchRoster: io.fetchRoster,
    options: io.options,
    env: io.env,
  };
  const [verb, ...rest] = argv;

  if (verb === undefined || verb === '--help' || verb === '-h' || verb === 'help') {
    resolved.out.write(USAGE);
    return verb === undefined ? 1 : 0;
  }

  // Last resort: whatever went wrong, the caller gets a JSON document on stdout
  // and a non-zero exit, never a stack trace where a result was promised.
  try {
    switch (verb) {
      case 'dispatch':
        return await runDispatch(rest, resolved);
      case 'steer':
        return runSteer(rest, resolved);
      case 'handback':
        return runHandback(rest, resolved);
      case 'status':
        return runStatus(rest, resolved);
      default:
        resolved.err.write(`${verb}: unknown verb\n\n${USAGE}`);
        return 1;
    }
  } catch (error) {
    const detail = error?.herdrError ? JSON.stringify(error.toJSON()) : `${error.name ?? 'Error'}: ${error.message}`;
    resolved.err.write(`${error.stack ?? detail}\n`);
    return failed(resolved.out, [`${verb}: ${detail}`]);
  }
}
