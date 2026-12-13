// The dispatch result document. `brief_text_delivered` exists to say what the
// agent actually received, so it must carry the full delivered text: the
// injected catalyst mandate plus the caller's brief, byte-identical to what
// the delivery path handed herdr. The rest of the document keeps its shape.
// User directive 2026-08-04: the mandate is prepended to every dispatch
// delivery, and the delivery record must not lie about what landed.

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import test from 'node:test';

import { main } from '../src/cli.mjs';
import { runDispatch } from '../src/dispatch.mjs';
import { CLAUDE_IDLE, OMP_IDLE, OMP_WORKING_GET, TRUST_PROMPT_CURRENT, claudeGetNoSession, rig } from './helpers/harness.mjs';

const CWD = '/tmp/catalyst-verify-omp';
const SESSION = { agent: 'omp', kind: 'path', value: '/tmp/catalyst-verify-omp/session.jsonl' };
const BRIEF = ['You are the catalyst meta-agent for cycle X.', '', 'DUTIES', '1. Monitor.', '2. Verify.'].join('\n');

/** The pinned mandate, with the agent's identity substituted. */
function mandateFor(name) {
  const identity = name ? `a catalyst agent named ${name}` : 'a catalyst agent';
  return [
    `CATALYST MANDATE: you are ${identity}. Before any other action, load`,
    'the catalyst bootstrap skill (skill://catalyst-v2) and, through the',
    'harness skill mechanism, the skill that owns your role; then follow',
    'the brief that follows.',
  ].join('\n');
}

/**
 * A one-agent dispatch rig that reaches a delivered, verified, wake-prescribed
 * launch: the happy path the result document is for. The fake herdr serves the
 * whole launch sequence, tab create through agent get.
 */
function happyDispatch() {
  const r = rig({
    tabCreate: {
      status: 0,
      stdout: `${JSON.stringify({
        id: 'cli:tab:create',
        result: { tab: { tab_id: 't1' }, root_pane: { pane_id: 'p1', cwd: CWD } },
      })}\n`,
    },
    agentStart: {
      status: 0,
      stdout: `${JSON.stringify({
        id: 'cli:agent:start',
        result: { agent: { agent_session: SESSION } },
      })}\n`,
    },
    agentGet: OMP_WORKING_GET,
    reads: [OMP_IDLE, OMP_IDLE, OMP_IDLE],
    prompt: { status: 0, stdout: '{"result":{}}' },
  });
  const input = {
    dispatch_id: 'result-text-test',
    heartbeat_ms: 60000,
    agents: [
      { name: 'meta', cwd: CWD, cli: 'omp', model: 'deepseek-v4.1-flash', kind: 'unit', brief: { mode: 'inline', text: BRIEF } },
    ],
  };
  const out = runDispatch(input, { env: r.env, options: r.options });
  return { r, input, out };
}

test('a dispatch result document records the full delivered text, mandate and all', () => {
  const { r, out } = happyDispatch();

  assert.equal(out.document.status, 'ok', JSON.stringify(out.document.failures));
  const agent = out.document.agents[0];
  const expected = `${mandateFor('meta')}\n\n${BRIEF}`;

  // The record carries the post-injection text, not the raw brief: it opens
  // with the mandate and the caller's brief follows after the blank line.
  assert.ok(agent.brief_text_delivered.startsWith('CATALYST MANDATE:'),
    'the recorded delivered text opens with the mandate marker');
  assert.equal(agent.brief_text_delivered, expected,
    'the recorded text is mandate plus the caller brief, one blank line between');
  assert.ok(agent.brief_text_delivered.endsWith(BRIEF), 'the caller brief closes the recorded text');

  // And it is byte-identical to what the delivery path actually handed herdr:
  // the record and the delivery cannot drift.
  const prompts = r.calls('agent prompt');
  assert.equal(prompts.length, 1, 'exactly one prompt was sent');
  assert.equal(agent.brief_text_delivered, prompts[0][3],
    'the recorded text is exactly the text the delivery path sent');
});

// User directive 2026-08-04: the result document records the resolved mandate
// mode per agent, and `brief_text_delivered` stays the exact text herdr
// received. A default dispatch resolves to injected (mandate prepended); a
// caller-owned all-unit dispatch delivers the fixture byte-for-byte.

test('a default dispatch records the resolved mandate mode as injected', () => {
  const { out } = happyDispatch();

  assert.equal(out.document.agents[0].mandate_mode, 'injected');
  assert.ok(out.document.agents[0].brief_text_delivered.startsWith('CATALYST MANDATE:'),
    'the injected mode still delivers the mandate');
});

test('a caller-owned unit dispatch delivers the fixture byte-for-byte and records caller_owned', () => {
  const r = rig({
    tabCreate: {
      status: 0,
      stdout: `${JSON.stringify({
        id: 'cli:tab:create',
        result: { tab: { tab_id: 't1' }, root_pane: { pane_id: 'p1', cwd: CWD } },
      })}\n`,
    },
    agentStart: {
      status: 0,
      stdout: `${JSON.stringify({
        id: 'cli:agent:start',
        result: { agent: { agent_session: SESSION } },
      })}\n`,
    },
    agentGet: OMP_WORKING_GET,
    reads: [OMP_IDLE, OMP_IDLE, OMP_IDLE],
    prompt: { status: 0, stdout: '{"result":{}}' },
  });
  const input = {
    dispatch_id: 'caller-owned-test',
    heartbeat_ms: 60000,
    mandate_mode: 'caller_owned',
    agents: [
      { name: 'judge', cwd: CWD, cli: 'omp', model: 'deepseek-v4.1-flash', kind: 'unit', brief: { mode: 'inline', text: BRIEF } },
    ],
  };
  const out = runDispatch(input, { env: r.env, options: r.options });

  assert.equal(out.document.status, 'ok', JSON.stringify(out.document.failures));
  const agent = out.document.agents[0];
  assert.equal(agent.mandate_mode, 'caller_owned', 'the resolved mode is recorded on the agent result');
  assert.equal(agent.brief_text_delivered, BRIEF, 'the recorded text is the fixture, byte-for-byte');
  assert.ok(!agent.brief_text_delivered.includes('CATALYST MANDATE:'), 'no mandate reached the record');

  const prompts = r.calls('agent prompt');
  assert.equal(prompts.length, 1, 'exactly one prompt was sent');
  assert.equal(prompts[0][3], BRIEF, 'herdr received exactly the fixture, byte-for-byte');
});

test('an unknown mandate_mode input fails before launch, nothing sent', async () => {
  const r = rig({});
  let out = '';
  const code = await main(['dispatch'], {
    out: { write: (chunk) => { out += chunk; } },
    err: { write: () => {} },
    stdin: Readable.from([JSON.stringify({
      dispatch_id: 'bad-mode',
      heartbeat_ms: 60000,
      mandate_mode: 'replay',
      agents: [
        { name: 'a', cwd: CWD, cli: 'omp', model: 'deepseek-v4.1-flash', thinking: 'low', kind: 'unit', brief: { mode: 'inline', text: 'x' } },
      ],
    })]),
    fetchRoster: () => [],
  });

  assert.equal(code, 1);
  const doc = JSON.parse(out);
  assert.equal(doc.status, 'failed');
  assert.deepEqual(doc.failures, ['mandate_mode: must be one of injected, caller_owned']);
  assert.equal(r.calls('tab create').length, 0, 'nothing launched');
  assert.equal(r.calls('agent prompt').length, 0, 'nothing delivered');
});

test('a caller_owned input with a non-unit agent fails before launch, nothing sent', async () => {
  const r = rig({});
  let out = '';
  const code = await main(['dispatch'], {
    out: { write: (chunk) => { out += chunk; } },
    err: { write: () => {} },
    stdin: Readable.from([JSON.stringify({
      dispatch_id: 'bad-owned',
      heartbeat_ms: 60000,
      mandate_mode: 'caller_owned',
      agents: [
        { name: 'worker-a', cwd: CWD, cli: 'omp', model: 'deepseek-v4.1-flash', thinking: 'low', brief: { mode: 'inline', text: 'x' } },
      ],
    })]),
    fetchRoster: () => [],
  });

  assert.equal(code, 1);
  const doc = JSON.parse(out);
  assert.equal(doc.status, 'failed');
  assert.deepEqual(doc.failures, [
    'agents[0].kind: mandate_mode "caller_owned" requires kind "unit" on every agent; "worker-a" is a "worker"',
  ]);
  assert.equal(r.calls('tab create').length, 0, 'nothing launched');
  assert.equal(r.calls('agent prompt').length, 0, 'nothing delivered');
});

test('the rest of the dispatch result document keeps its shape', () => {
  const { out } = happyDispatch();
  const agent = out.document.agents[0];

  assert.equal(out.document.dispatch_id, 'result-text-test');
  assert.equal(out.document.status, 'ok');
  assert.deepEqual(out.document.not_launched, []);
  assert.deepEqual(out.document.prior_failures, []);
  assert.deepEqual(out.document.failures, []);

  assert.equal(agent.name, 'meta');
  assert.equal(agent.cwd, CWD);
  assert.equal(agent.tab_id, 't1');
  assert.equal(agent.pane_id, 'p1');
  assert.deepEqual(agent.session, SESSION);
  assert.equal(agent.model, 'deepseek-v4.1-flash');
  assert.equal(agent.effort, null);
  assert.equal(agent.thinking, null);
  assert.equal(agent.status_at_return, 'working');
  assert.deepEqual(agent.brief_delivery, {
    verified: true,
    attempts: 1,
    // The status bar carries the cwd, which contains a brief subject word
    // (`catalyst`), so the read-back subject grep matches on the first sample.
    subject_match: true,
    method: 'indirect',
  });
  assert.deepEqual(agent.wake, {
    owed_by: 'caller',
    armed_by_tool: false,
    command: 'herdr agent wait meta --timeout 60000',
    timeout_ms: 60000,
    settled_at_return: false,
    already_running: false,
    existing_wait_pid: null,
    instruction: 'meta is live and UNWATCHED until you run `herdr agent wait meta --timeout 60000` as a background job of YOUR harness (Claude Code: run_in_background: true; pi: the bash_background tool). This tool cannot wake you: a wait it spawned would be orphaned and its exit would reach nobody.',
  });

  assert.deepEqual(out.document.roster_reconciliation, {
    expected: 1,
    live_on_brief: 0,
    wakes_prescribed: 1,
    wakes_run_by_caller: 'unknown to this tool; read `status` after you arm them',
    agree: false,
  });

  // The persisted document on disk is the same record `status` reads back.
  assert.ok(existsSync(out.persisted), 'the result document is persisted');
  assert.deepEqual(JSON.parse(readFileSync(out.persisted, 'utf8')), out.document);
});

// --- herdr 0.8.0: a claude launch must not fail for a missing agent_session ---
// herdr 0.8.0 publishes no `agent_session` for a claude agent (incident
// 2026-08-18-c2d-claude-session-identity; d1/d2 failed at
// session_not_established over it). The launch gate must not wait for a session
// that never comes: claude readiness is the CLI demonstrably up (status plus
// interactive_ready), and the session identity is derived from the fields herdr
// *does* publish (name, terminal_id, pane_id), so delivery is still keyed and
// attributed. The omp gate, whose session herdr does publish, is untouched.

/** The session-gate windows sized for a fake-herdr test, not a cold start. */
function fastGates(r) {
  const env = {
    ...r.env,
    CATALYST_DISPATCH_SCREEN_ATTEMPTS: '2',
    CATALYST_DISPATCH_SCREEN_INTERVAL_MS: '0',
    CATALYST_DISPATCH_SESSION_ATTEMPTS: '2',
    CATALYST_DISPATCH_SESSION_INTERVAL_MS: '0',
  };
  return { env, options: { ...r.options, env } };
}

test('a claude launch with no agent_session published still completes; session identity is derived from herdr fields', () => {
  const r = rig({
    tabCreate: {
      status: 0,
      stdout: `${JSON.stringify({
        id: 'cli:tab:create',
        result: { tab: { tab_id: 'w1:t9' }, root_pane: { pane_id: 'w1:p9', cwd: CWD } },
      })}\n`,
    },
    // herdr 0.8.0 `agent start` returns no agent_session either.
    agentStart: { status: 0, stdout: '{"result":{"agent":{}}}\n' },
    agentGet: claudeGetNoSession({ name: 'probe-claude', cwd: CWD, pane: 'w1:p9', tab: 'w1:t9', terminal: 'term_0804' }),
    reads: [CLAUDE_IDLE],
    prompt: { status: 0, stdout: '{"result":{}}' },
  });
  const { env, options } = fastGates(r);
  const input = {
    dispatch_id: 'claude-no-session-test',
    heartbeat_ms: 60000,
    agents: [
      { name: 'probe-claude', cwd: CWD, cli: 'claude', model: 'claude-opus-5-5', kind: 'unit', brief: { mode: 'inline', text: BRIEF } },
    ],
  };
  const out = runDispatch(input, { env, options });

  assert.equal(out.document.status, 'ok', JSON.stringify(out.document.failures));
  const agent = out.document.agents[0];
  assert.deepEqual(agent.session, {
    agent: 'claude',
    kind: 'derived',
    source: 'herdr:agent',
    value: 'herdr:agent:probe-claude:term_0804:w1:p9',
  }, 'the derived session identity is built from herdr-published fields');
  assert.equal(agent.brief_delivery.verified, true, 'the brief landing is verified');
  assert.equal(agent.brief_delivery.method, 'composer', 'claude delivery is verified by the composer method');
  assert.ok(agent.wake.command.startsWith('herdr agent wait probe-claude'), 'a settle wake command is handed back');
  assert.deepEqual(out.document.failures, []);
  assert.equal(r.calls('agent prompt').length, 1, 'the brief was delivered exactly once');
});

// A claude readiness exit must not fire before the screen is read: herdr
// reports interactive_ready as soon as the CLI starts, which on a never-trusted
// cwd precedes the workspace trust prompt. Exiting the screen poll on
// interactive_ready leaves the gate unanswered and delivery finds no composer
// (observed live 2026-08-18 on the probe launch). The poll must see the trust
// prompt, answer it, and only then proceed.
const TRUST_LIVE_FOR_CWD = [
  'claude --model claude-opus-5-5',
  '',
  '──────────────────────────────────────────────────────────────────',
  ' Accessing workspace:',
  '',
  ` ${CWD}`,
  '',
  ' Quick safety check: Is this a project you created or one you trust?',
  '',
  ' ❯ 1. Yes, I trust this folder',
  '   2. No, exit',
  '',
  ' Enter to confirm · Esc to cancel',
].join('\n');

test('a claude launch on a never-trusted cwd sees and answers the trust prompt, then delivers', () => {
  const r = rig({
    tabCreate: {
      status: 0,
      stdout: `${JSON.stringify({
        id: 'cli:tab:create',
        result: { tab: { tab_id: 'w1:t0' }, root_pane: { pane_id: 'w1:p0', cwd: CWD } },
      })}\n`,
    },
    agentStart: { status: 0, stdout: '{"result":{"agent":{}}}\n' },
    agentGet: claudeGetNoSession({ name: 'probe-claude', cwd: CWD, pane: 'w1:p0', tab: 'w1:t0', terminal: 'term_0804' }),
    reads: [TRUST_LIVE_FOR_CWD],
    readsAfterEnter: [CLAUDE_IDLE, CLAUDE_IDLE, CLAUDE_IDLE, CLAUDE_IDLE, CLAUDE_IDLE, CLAUDE_IDLE, CLAUDE_IDLE, CLAUDE_IDLE],
    prompt: { status: 0, stdout: '{"result":{}}' },
  });
  const { env, options } = fastGates(r);
  const input = {
    dispatch_id: 'claude-trust-test',
    heartbeat_ms: 60000,
    agents: [
      { name: 'probe-claude', cwd: CWD, cli: 'claude', model: 'claude-opus-5-5', kind: 'unit', brief: { mode: 'inline', text: BRIEF } },
    ],
  };
  const out = runDispatch(input, { env, options });

  assert.equal(out.document.status, 'ok', JSON.stringify(out.document.failures));
  const agent = out.document.agents[0];
  assert.deepEqual(agent.session, {
    agent: 'claude',
    kind: 'derived',
    source: 'herdr:agent',
    value: 'herdr:agent:probe-claude:term_0804:w1:p0',
  }, 'the derived session identity is built from herdr-published fields');
  assert.equal(agent.brief_delivery.verified, true, 'the brief landed after the trust prompt was answered');
  assert.equal(agent.brief_delivery.method, 'composer');
  assert.deepEqual(out.document.failures, []);
  assert.equal(r.calls('agent prompt').length, 1, 'the brief was delivered exactly once');
  const enters = r.calls('agent send-keys');
  assert.ok(enters.some((argv) => argv.includes('enter')), 'the trust prompt was answered with Enter');
});

// Regression anchor: 2026-10-28. herdr 0.9.5 refuses `agent start` with
// agent_not_ready when the CLI stops on a startup dialog, so the trust screen
// the launch owes an answer is never reached and every claude dispatch fails
// before delivery. The refusal is a startup gate like any other: answer a
// screen that names the requested cwd, then let the confirmation step judge
// whether the CLI came up.
const TRUST_CURRENT_FOR_CWD = TRUST_PROMPT_CURRENT.split('/tmp/catalyst-verify').join(CWD);

test('a claude launch herdr refuses at startup for a trust dialog is answered and completed', () => {
  const r = rig({
    tabCreate: {
      status: 0,
      stdout: `${JSON.stringify({
        id: 'cli:tab:create',
        result: { tab: { tab_id: 'w1:t0' }, root_pane: { pane_id: 'w1:p0', cwd: CWD } },
      })}\n`,
    },
    agentStart: {
      status: 1,
      stderr: `${JSON.stringify({ error: { code: 'agent_not_ready', message: 'agent probe-claude is blocked during startup and is not ready for prompts' } })}\n`,
    },
    agentGet: claudeGetNoSession({ name: 'probe-claude', cwd: CWD, pane: 'w1:p0', tab: 'w1:t0', status: 'blocked' }),
    agentGetAfterEnter: claudeGetNoSession({ name: 'probe-claude', cwd: CWD, pane: 'w1:p0', tab: 'w1:t0', terminal: 'term_0804' }),
    reads: [TRUST_CURRENT_FOR_CWD],
    readsAfterEnter: [CLAUDE_IDLE, CLAUDE_IDLE, CLAUDE_IDLE, CLAUDE_IDLE],
    prompt: { status: 0, stdout: '{"result":{}}' },
  });
  const { env, options } = fastGates(r);
  const input = {
    dispatch_id: 'claude-start-blocked-test',
    heartbeat_ms: 60000,
    agents: [
      { name: 'probe-claude', cwd: CWD, cli: 'claude', model: 'claude-opus-5-5', kind: 'unit', brief: { mode: 'inline', text: BRIEF } },
    ],
  };
  const out = runDispatch(input, { env, options });

  assert.equal(out.document.status, 'ok', JSON.stringify(out.document.failures));
  assert.deepEqual(r.calls('agent send-keys')[0].slice(2), ['probe-claude', 'down', 'enter'],
    'the cursor is walked onto the accept row before confirming');
  const agent = out.document.agents[0];
  assert.equal(agent.brief_delivery.verified, true, 'the brief landed after the startup gate was answered');
  assert.deepEqual(out.document.failures, []);
  assert.equal(r.calls('agent prompt').length, 1, 'the brief was delivered exactly once');
});

test('the omp session gate is not weakened: a session-less omp launch still fails session_not_established', () => {
  const r = rig({
    tabCreate: {
      status: 0,
      stdout: `${JSON.stringify({
        id: 'cli:tab:create',
        result: { tab: { tab_id: 't1' }, root_pane: { pane_id: 'p1', cwd: CWD } },
      })}\n`,
    },
    agentStart: { status: 0, stdout: '{"result":{"agent":{}}}\n' },
    agentGet: {
      status: 0,
      stdout: `${JSON.stringify({
        id: 'cli:agent:get',
        result: { agent: { agent: 'omp', agent_status: 'working', cwd: CWD, screen_detection_skipped: true } },
      })}\n`,
    },
    reads: [''],
    prompt: { status: 0, stdout: '{"result":{}}' },
  });
  const { env, options } = fastGates(r);
  const input = {
    dispatch_id: 'omp-gate-intact-test',
    heartbeat_ms: 60000,
    agents: [
      { name: 'a', cwd: CWD, cli: 'omp', model: 'deepseek-v4.1-flash', thinking: 'max', kind: 'unit', brief: { mode: 'inline', text: 'do it' } },
    ],
  };
  const out = runDispatch(input, { env, options });

  assert.equal(out.document.status, 'failed');
  assert.equal(out.document.failures[0]?.step, 'session_not_established',
    'the omp gate still fails a launch whose session never publishes');
  assert.equal(r.calls('agent prompt').length, 0, 'nothing was delivered without a session');
});
