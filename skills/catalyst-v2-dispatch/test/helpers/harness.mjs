// Shared test rig: a temp state dir, a fake herdr, and the real screens the
// tool has to classify. The captures below are verbatim from live terminals.

import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const FAKE_HERDR = join(here, 'fake-herdr.mjs');
chmodSync(FAKE_HERDR, 0o755);

// One process-level sweep per run: node --test executes each test file in its
// own process, so the exit handler below removes every dir rig() created in
// that process. rmSync is synchronous, which the exit event requires.
const rigDirs = [];
let rigCleanupRegistered = false;
function registerRigCleanup() {
  if (rigCleanupRegistered) return;
  rigCleanupRegistered = true;
  process.on('exit', () => {
    for (const dir of rigDirs) rmSync(dir, { recursive: true, force: true });
  });
}

/** A fake herdr plus the env and options the tool needs to reach it. */
export function rig(state = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'catalyst-dispatch-test-'));
  rigDirs.push(dir);
  registerRigCleanup();
  // Wait-liveness injection: psLines feeds liveWaitFor's process scan and
  // environByPid feeds its owner-attribution read, kept out of the herdr state.
  const { psLines, environByPid, ...herdrState } = state;
  const statePath = join(dir, 'state.json');
  writeFileSync(statePath, `${JSON.stringify(herdrState, null, 2)}\n`);
  let psBin;
  if (Array.isArray(psLines)) {
    psBin = join(dir, 'ps');
    writeFileSync(psBin, `#!/bin/sh\ncat <<'EOF'\n${psLines.join('\n')}\nEOF\n`);
    chmodSync(psBin, 0o755);
  }
  const readEnviron = environByPid
    ? (pid) => (Object.prototype.hasOwnProperty.call(environByPid, pid) ? environByPid[pid] : null)
    : undefined;
  const env = {
    ...process.env,
    XDG_STATE_HOME: join(dir, 'state'),
    FAKE_HERDR_STATE: statePath,
    // No real waiting in tests; the windows themselves are covered by counting
    // the calls the tool made, not by how long it slept.
    CATALYST_DISPATCH_SCREEN_INTERVAL_MS: '0',
    CATALYST_DISPATCH_COMPOSER_INTERVAL_MS: '0',
    CATALYST_DISPATCH_ENTER_BACKOFF_MS: '0',
    CATALYST_DISPATCH_SESSION_PROOF_MS: '0',
    CATALYST_DISPATCH_SESSION_PROOF_INTERVAL_MS: '0',
    CATALYST_DISPATCH_PROMPT_FORCE: '1',
  };
  return {
    dir,
    env,
    options: {
      bin: FAKE_HERDR,
      env,
      ...(psBin ? { psBin } : {}),
      ...(readEnviron ? { readEnviron } : {}),
    },
    state: () => JSON.parse(readFileSync(statePath, 'utf8')),
    // A run that made no herdr call at all writes no log, and "nothing was
    // called" is an answer some tests are asking for.
    calls: (verb) => (JSON.parse(readFileSync(statePath, 'utf8')).calls ?? [])
      .filter((argv) => `${argv[0]} ${argv[1]}` === verb),
  };
}

/**
 * The capture that aborted dispatch 2026-08-01-control-ocr-profile: direnv, a
 * nix flake env dump and a pnpm update notice, with `claude` only just issued.
 * The pnpm banner is the box that got read as a keyboard gate.
 */
export const SHELL_STARTUP_NOISE = [
  'claude --model opus --effort high',
  'direnv: loading /workspaces/statswatch/statswatch-native/.envrc',
  'direnv: using flake',
  'node v22.22.3 | pnpm 11.5.3',
  'Already up to date',
  '╭──────────────────────────────────────────╮',
  '│                                          │',
  '│   Update available! 11.5.3 → 11.18.0.    │',
  '│   Changelog: https://pnpm.io/v/11.18.0   │',
  '│   To update, run: pnpm add -g pnpm       │',
  '│                                          │',
  '╰──────────────────────────────────────────╯',
  'Done in 358ms using pnpm v11.5.3',
  'direnv: export +AR +AS +CC +CONFIG_SHELL +CXX +HOST_PATH +IN_NIX_SHELL',
  'vscode ➜ /workspaces/statswatch/statswatch-native (main) $ claude --model opus --effort high',
].join('\n');

/** A live Claude Code screen at an idle empty composer. */
export const CLAUDE_IDLE = [
  '● Ready when you are.',
  '',
  '─────────────────────────────────────────────',
  '❯ ',
  '─────────────────────────────────────────────',
  '  Opus 5 | 72k/1.0M (7%)',
  '  ⏵⏵ auto mode on · 1 shell · ⇐ for agents',
].join('\n');

/** The same screen with a multi-line paste parked in the composer. */
export const CLAUDE_PARKED_PASTE = [
  '● Ready when you are.',
  '',
  '─────────────────────────────────────────────',
  '❯ [Pasted text #1 +43 lines]',
  '─────────────────────────────────────────────',
  '  Opus 5 | 72k/1.0M (7%)',
  '  ⏵⏵ auto mode on · 1 shell · ⇐ for agents',
].join('\n');

/**
 * Claude Code mid-turn with a message queued behind the running one: the
 * composer area carries the hint `Press up to edit queued messages` where the
 * prompt would be. Ghost text — a rendering, not an editable buffer. It cannot
 * be submitted, it is immune to a keystroke, and it clears itself when the turn
 * ends. Read as parked user text it refused a steer
 * (incident 2026-08-01-dispatch-steer-ghost-text-refused).
 */
export const CLAUDE_GHOST_QUEUED = [
  '● Deciphering… (2m 6s · ↓ 9.1k tokens · thinking)',
  '',
  '─────────────────────────────────────────────',
  '❯ Press up to edit queued messages',
  '─────────────────────────────────────────────',
  '  Opus 5 | 97k/1.0M (10%)',
  '  ⏵⏵ auto mode on · 1 shell · ⇐ for agents',
].join('\n');

/** A composer holding half a thought the user really did type. */
export const CLAUDE_FOREIGN_TEXT = CLAUDE_IDLE.replace('❯ ', '❯ half a thought the user was typing');

/** The same composer one backspace later: real input shortens by a character. */
export const CLAUDE_FOREIGN_TEXT_BACKSPACED = CLAUDE_IDLE.replace('❯ ', '❯ half a thought the user was typin');

/**
 * Claude Code 2.1.316 (captured live 2026-10-31, session 0411d547): the
 * generated session title is drawn inside the composer's top border. The line
 * above the prompt is 200 cells: 176 leading dashes, the title padded by
 * spaces, and one closing dash, 177 dashes in all. The transcript box and the
 * survey question above it are what the old reader misclassified as a dialog
 * once the titled border failed its rule test.
 */
const CLAUDE_TITLED_BORDER = `${'─'.repeat(176)} Nyx Plane board setup ─`;
const CLAUDE_TITLED_CLOSE = '─'.repeat(200);

export const CLAUDE_TITLED_IDLE = [
  '● How is Claude doing this session? (optional)',
  '  1: Bad    2: Fine   3: Good   0: Dismiss',
  '',
  '╭──────────────────────────────────────────╮',
  '│ older conversation                       │',
  '╰──────────────────────────────────────────╯',
  '',
  CLAUDE_TITLED_BORDER,
  '❯',
  CLAUDE_TITLED_CLOSE,
  '  Haiku 5.5 | [██████████░░░░░░] 607k/1.0M (61%) | [░░░░░░░░░░░░░░░░] 1.0% for 4hr 25m | Weekly: 77.0%',
].join('\n');

/** The titled composer holding half a thought the user really typed. */
export const CLAUDE_TITLED_FOREIGN_TEXT = CLAUDE_TITLED_IDLE.replace(
  '\n❯\n',
  '\n❯ half a thought the user was typing\n',
);

/** The same titled composer one backspace later. */
export const CLAUDE_TITLED_FOREIGN_TEXT_BACKSPACED = CLAUDE_TITLED_IDLE.replace(
  '\n❯\n',
  '\n❯ half a thought the user was typin\n',
);

/** The titled composer showing Claude's queued-messages hint mid-turn. */
export const CLAUDE_TITLED_GHOST_QUEUED = CLAUDE_TITLED_IDLE.replace(
  '\n❯\n',
  '\n❯ Press up to edit queued messages\n',
);

/** herdr `agent get` for a live claude agent, carrying the pane the tool types into. */
export const CLAUDE_GET = {
  status: 0,
  stdout: `${JSON.stringify({
    id: 'cli:agent:get',
    result: {
      agent: {
        agent: 'claude',
        agent_status: 'working',
        agent_session: { agent: 'claude', kind: 'id', value: 'a29741d8' },
        cwd: '/tmp/catalyst-verify',
        pane_id: 'w6:p5',
      },
    },
  })}\n`,
};

/**
 * herdr `agent get` for a live claude agent on herdr 0.8.0: no `agent_session`
 * field at all — the 0.8.0 regression behind incident
 * 2026-08-18-c2d-claude-session-identity — but the agent is up (working,
 * interactive_ready) and herdr publishes the identity fields c2d derives its
 * session identity from: name, terminal_id, pane_id.
 */
export function claudeGetNoSession({ name = 'orchestrator', cwd = '/tmp/catalyst-verify', pane = 'w1:p5', terminal = 'term_0804', tab = 'w1:t5', status = 'working' } = {}) {
  return {
    status: 0,
    stdout: `${JSON.stringify({
      id: 'cli:agent:get',
      result: {
        agent: {
          agent: 'claude',
          agent_status: status,
          cwd,
          interactive_ready: true,
          name,
          pane_id: pane,
          tab_id: tab,
          terminal_id: terminal,
        },
      },
    })}\n`,
  };
}

/** The workspace trust prompt Claude Code actually draws (captured live,
 * 2026-08-01): rules rather than a box, and wording the tool's original marker
 * did not match. It gates the keyboard and publishes no session behind it.
 */
export const TRUST_PROMPT_LIVE = [
  'vscode ➜ /tmp/catalyst-verify (master) $ claude --model sonnet --effort low',
  '',
  '──────────────────────────────────────────────────────────────────',
  ' Accessing workspace:',
  '',
  ' /tmp/catalyst-verify',
  '',
  " Quick safety check: Is this a project you created or one you trust?",
  '',
  " Claude Code'll be able to read, edit, and execute files here.",
  '',
  ' ❯ 1. Yes, I trust this folder',
  '   2. No, exit',
  '',
  ' Enter to confirm · Esc to cancel',
].join('\n');

/**
 * Claude Code 2.1.312's trust prompt (captured live 2026-10-28): the same
 * safety check, now drawn as a plain list whose cursor starts on `No, exit`,
 * plus a warning naming the folder's pre-approved tool permissions. A bare
 * Enter here exits the CLI instead of trusting the folder.
 */
export const TRUST_PROMPT_CURRENT = [
  '❯ claude --model claude-opus-5-5',
  '',
  '──────────────────────────────────────────────────────────────────',
  ' Accessing workspace:',
  '',
  ' /tmp/catalyst-verify',
  '',
  ' Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source project, or work from your team). If not, take a moment to',
  " review what's in this folder first.",
  '',
  " Claude Code'll be able to read, edit, and execute files here.",
  '',
  ' ⚠ This folder pre-approves 14 tool permissions in .claude/settings.local.json:',
  '   WebSearch, Bash(pnpm add:*), Bash(pnpm install), Bash(cat:*), and 10 more',
  ' These will apply without asking. Only proceed if you trust this configuration.',
  '',
  ' Security guide',
  '',
  ' ❯ No, exit',
  '   Yes, I trust this folder',
  '',
  ' Enter to confirm · Esc to cancel',
].join('\n');

/** The older boxed wording, kept so the marker set never loses a form. */
export const TRUST_PROMPT = [
  '╭─────────────────────────────────────────────╮',
  '│ Do you trust the files in this folder?      │',
  '│                                             │',
  '│ /workspaces/statswatch/statswatch-native    │',
  '│                                             │',
  '│ ❯ 1. Yes, proceed                           │',
  '│   2. No, exit                               │',
  '╰─────────────────────────────────────────────╯',
].join('\n');

/** A gated screen the tool has no answer for: a real abort. */
export const UNKNOWN_GATE = [
  '╭─────────────────────────────────────────────╮',
  '│ Select login method                         │',
  '│ ❯ 1. Subscription                           │',
  '│   2. API key                                │',
  '╰─────────────────────────────────────────────╯',
].join('\n');

/**
 * A live opencode/omp screen at rest (captured 2026-08-01): a status box and no
 * `❯` composer line, which is why the composer extractor finds nothing here and
 * omp delivery cannot lean on a composer read. herdr reports omp panes with
 * screen_detection_skipped for the same reason.
 */
export const OMP_IDLE = [
  ' Connected to MCP servers: context-mode, context7.',
  '',
  ' Done. Task complete.',
  '',
  '╭── π  ▶ ⬢ DeepSeek V4 Flash · ◉ max ▶ 🗑 /tmp/catalyst-verify-omp ▶──◀ 💾 60.9% ◀ ⚡ 8.8 tok/s ◀ ⏱ 9.9s ◀ ⏱ 16:35 ──╮',
  '╰─                                                                                                              ─╯',
].join('\n');

/**
/**
 * The same omp pane with a live user draft in the composer (captured
 * 2026-08-03): the user's half-typed message sits in the bottom bar, where
 * omp draws its input buffer. A delivery over this appends to the draft and
 * submits both as one message — the incident shape.
 */
export const OMP_DRAFT = [
  ' Connected to MCP servers: context-mode, context7.',
  '',
  ' Done. Task complete.',
  '',
  '╭── π  ▶ ⬢ DeepSeek V4 Flash · ◉ max ▶ 🗑 /tmp/catalyst-verify-draft ▶──◀ 💾 60.9% ◀ ⏱ 16:42 ──╮',
  '╰─ half a thought the user was typing                                                                                              ─╯',
].join('\n');

/**
 * The same pane under omp 18.x (captured live 2026-08-24): any text in the
 * buffer switches the composer to a `❯` editor between two horizontal rules,
 * with the model/status footer drawn below it, and the status box's bottom
 * bar disappears entirely. The upper rule carries the token meter, so only
 * the lower rule closes the block.
 */
export const OMP_DRAFT_EDITOR = [
  ' Tip: Please use nerdfont 😭.',
  ' Connected to MCP servers: plane, context7.',
  '────────────────────────────────────── ◫ 1.9%/1M ⟲ · ⏱ 22:32 ─',
  '❯ live draft specimen                                        ',
  '──────────────────────────────────────────────────────────────',
  ' π  · ⬢ DeepSeek V4 Flash · ◒ high · 🗑 /tmp/omp-style-probe',
].join('\n');

/**
 * A fresh omp 18.x tab (captured live 2026-10-28): an empty buffer, with omp's
 * thinking-effort hint drawn right-aligned on the composer line. The hint is
 * chrome, and a capture cannot tell it from a draft; the ghost probe is what
 * settles it. Reading it as input held every fresh omp dispatch.
 */
export const OMP_IDLE_EDITOR_HINT = [
  '────────────────────────────────────── ◫ 2.1%/1M ⟲ · ⏱ 10:55 ─',
  '❯                                                                                          ⇧⇥ to change thinking effort',
  '──────────────────────────────────────────────────────────────',
  ' π  · ◉ DeepSeek V4 Flash · 📁 /tmp/catalyst-verify-omp · ⑂ main',
].join('\n');

/** A real draft on the same render: the hint beside text the user typed. */
export const OMP_DRAFT_EDITOR_HINT = [
  '────────────────────────────────────── ◫ 2.1%/1M ⟲ · ⏱ 10:55 ─',
  '❯ half a thought                                              ⇧⇥ to change thinking effort',
  '──────────────────────────────────────────────────────────────',
  ' π  · ◉ DeepSeek V4 Flash · 📁 /tmp/catalyst-verify-omp · ⑂ main',
].join('\n');

/** The same line after a backspace: one buffer character gone. */
export const OMP_DRAFT_EDITOR_HINT_BACKSPACED = [
  '────────────────────────────────────── ◫ 2.1%/1M ⟲ · ⏱ 10:55 ─',
  '❯ half a though                                              ⇧⇥ to change thinking effort',
  '──────────────────────────────────────────────────────────────',
  ' π  · ◉ DeepSeek V4 Flash · 📁 /tmp/catalyst-verify-omp · ⑂ main',
].join('\n');

/** The 17.x bar after one backspace, for the bar render's draft test. */
export const OMP_DRAFT_BACKSPACED = [
  ' Connected to MCP servers: context-mode, context7.',
  '',
  ' Done. Task complete.',
  '',
  '╭── π  ▶ ⬢ DeepSeek V4 Flash · ◉ max ▶ 🗑 /tmp/catalyst-verify-draft ▶──◀ 💾 60.9% ◀ ⏱ 16:42 ──╮',
  '╰─ half a thought the user was typin                                                                                              ─╯',
].join('\n');

/** The same omp pane with a large paste parked in the composer (captured
 * 2026-08-01): a chip like "[Paste #1, +107 lines]" and the agent left idle.
 * The wording differs from Claude Code's "[Pasted text #1 +43 lines]": a comma
 * before the count and a different noun, which is why the omp path matches its
 * own chip form rather than the claude placeholder.
 */
export const OMP_PARKED_PASTE = [
  ' Connected to MCP servers: context-mode, context7.',
  '',
  ' Waiting for your message.',
  '',
  '╭── π  ▶ ⬢ DeepSeek V4 Flash · ◉ max ▶ 🗑 /tmp/catalyst-verify-park ▶──◀ 💾 60.9% ◀ ⏱ 16:41 ──╮',
  ' [Paste #1, +107 lines]',
  '╰─                                                                                             ─╯',
].join('\n');

/** The omp pane after the parked paste was released: working, no chip. */
export const OMP_WORKING = [
  ' Connected to MCP servers: context-mode, context7.',
  '',
  ' Working on your request.',
  '',
  '╭── π  ▶ ⬢ DeepSeek V4 Flash · ◉ max ▶ 🗑 /tmp/catalyst-verify-park ▶──◀ 💾 60.9% ◀ ⚡ 8.8 tok/s ◀ ⏱ 16:41 ──╮',
  '╰─                                                                                                              ─╯',
].join('\n');

/**
 * The same omp pane under omp 18.1.4 (captured live 2026-09-06 on
 * repro-omp-multiline): a large multi-line paste no longer parks as a text
 * chip — it parks as a file attachment. The `❯` editor holds "📄 #N" and a
 * preview card above the status rule shows the first lines of the pasted
 * text with its line count in the bottom border. One Enter releases it, the
 * same recovery the text chip used; the tool's chip detector must recognize
 * this render or the honest failure fires with the text still parked.
 */
export const OMP_ATTACHMENT_PARKED = [
  ' Connected to MCP servers: context7, context7:context7.',
  '',
  ' REPRO-READY',
  '╭── 📄 #1 ───╮',
  '│A2A: task 4…│',
  '│            │',
  '│Files (20, …│',
  '│  deploy/cm…│',
  '╰ +103 lines ╯',
  '',
  '──────────────────── ⏱ OpenCode Go · 5h 11% (3h 55m) · 💾 87.64% · ⏱ 10:56 ─',
  '❯ 📄 #1',
  '────────────────────────────────────────────────────────────────────────────',
  ' π  · ◉ DeepSeek V4 Flash · 🗑 c2d-multiline-repro',
].join('\n');

/** herdr `agent get` for a live omp agent mid-turn. */
export const OMP_WORKING_GET = {
  status: 0,
  stdout: `${JSON.stringify({
    id: 'cli:agent:get',
    result: {
      agent: {
        agent: 'omp',
        agent_status: 'working',
        agent_session: { agent: 'omp', kind: 'path', value: '/tmp/catalyst-verify-omp/session.jsonl' },
        cwd: '/tmp/catalyst-verify-omp',
        screen_detection_skipped: true,
      },
    },
  })}\n`,
};

export const HERDR_STALL_STDERR = `${JSON.stringify({
  error: {
    code: 'agent_prompt_stalled',
    message: 'agent prompt produced no observed state change within 5000 ms; status is idle and state_change_seq remained 16',
  },
  id: 'cli:agent:prompt',
})}\n`;

// --- pi (captured live 2026-12-04, pi 1.7.0 with the catalyst footer) --------
// pi draws its editor between two full-width rules with no prompt marker, and
// its footer (model line, usage line, extension statuses) below the lower rule.

const PI_RULE = '─'.repeat(119);
const PI_FOOTER = [
  'π  deepseek-v4.1-flash · low  /tmp/…/scratchpad/probe   master',
  '                                                         5h 0% 4h55m · 7d 65% 2d11h · mo 77% 11d19h  0.0%/1.0M  12:27',
];

function piScreen(editor, { top = PI_RULE, below = PI_FOOTER } = {}) {
  return [' OK', '', top, ...editor, PI_RULE, ...below].join('\n');
}

/** A quiet pi editor: one blank line between the rules. */
export const PI_IDLE = piScreen(['']);

/** A pi editor holding a user's draft. */
export const PI_DRAFT = piScreen(['half a thought the user was typing']);

/** The same draft after the ghost probe's backspace. */
export const PI_DRAFT_BACKSPACED = piScreen(['half a thought the user was typin']);

/** A multi-line draft: pi grows the editor one row per line. */
export const PI_DRAFT_MULTILINE = piScreen(['line one', 'line two', 'line three']);

/** A large bracketed paste parked as a chip in the pi editor. */
export const PI_PARKED_PASTE = piScreen(['[paste #1 +62 lines]']);

/** A turn in flight: the spinner sits in the top rule as a title segment. */
export const PI_WORKING = piScreen([''], { top: `── ⠹ Working ${'─'.repeat(105)}` });

/** Settled with a bash_background job running: the footer's status line. */
export const PI_IDLE_ONE_SHELL = piScreen([''], { below: [...PI_FOOTER, '· 1 shell ·'] });

/** pi's startup banner before the editor draws: no rules at all. */
export const PI_STARTING = [' ▀▀█  v1.7.0', ' █▀ █ escape interrupt · ctrl+c/ctrl+d clear/exit'].join('\n');

export const PI_WORKING_GET = {
  status: 0,
  stdout: `${JSON.stringify({
    id: 'cli:agent:get',
    result: {
      agent: {
        agent: 'pi',
        agent_status: 'working',
        agent_session: { agent: 'pi', kind: 'path', value: '/tmp/catalyst-verify-pi/session.jsonl' },
        cwd: '/tmp/catalyst-verify-pi',
        screen_detection_skipped: true,
      },
    },
  })}\n`,
};
