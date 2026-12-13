// pi as a dispatch CLI: its editor render, delivery over it, the schema rules,
// and the `pi --list-models` catalog. Screens are the live captures of
// 2026-12-04 (pi 1.7.0 under herdr), kept in helpers/harness.mjs.

import assert from 'node:assert/strict';
import test from 'node:test';

import { deliver, hasOmpParkedChip } from '../src/deliver.mjs';
import { loadCatalog, parsePiModelTable } from '../src/models.mjs';
import { preflight } from '../src/preflight.mjs';
import { validateDispatchInput as validate } from '../src/schema.mjs';
import { piComposerText } from '../src/screens.mjs';
import { backgroundShells } from '../src/status.mjs';
import {
  HERDR_STALL_STDERR,
  PI_DRAFT,
  PI_DRAFT_BACKSPACED,
  PI_DRAFT_MULTILINE,
  PI_IDLE,
  PI_IDLE_ONE_SHELL,
  PI_PARKED_PASTE,
  PI_STARTING,
  PI_WORKING,
  PI_WORKING_GET,
  claudeGetNoSession,
  rig,
} from './helpers/harness.mjs';

const BRIEF = ['You are a catalyst unit.', '', 'Do the thing.'].join('\n');

// --- editor render -----------------------------------------------------------

test('a quiet pi editor reads as an empty composer', () => {
  assert.equal(piComposerText(PI_IDLE).trim(), '');
});

test('a pi draft reads as the editor text, every line of it', () => {
  assert.equal(piComposerText(PI_DRAFT), 'half a thought the user was typing');
  assert.equal(piComposerText(PI_DRAFT_MULTILINE), 'line one\nline two\nline three');
});

test('the working spinner in the top rule still bounds the pi editor', () => {
  assert.equal(piComposerText(PI_WORKING).trim(), '');
});

test('the extension status line under the footer still leaves the editor readable', () => {
  assert.equal(piComposerText(PI_IDLE_ONE_SHELL).trim(), '');
});

test('a pi screen without its two rules has no readable composer', () => {
  assert.equal(piComposerText(PI_STARTING), null);
});

test('a pi parked paste is recognized by the chip pattern', () => {
  assert.equal(piComposerText(PI_PARKED_PASTE), '[paste #1 +62 lines]');
  assert.equal(hasOmpParkedChip(PI_PARKED_PASTE), true);
  assert.equal(hasOmpParkedChip(PI_IDLE), false);
});

test('a bash_background job shows as a parked shell on a settled pi screen', () => {
  assert.equal(backgroundShells(PI_IDLE_ONE_SHELL), 1);
  assert.equal(backgroundShells(PI_IDLE), null);
});

// --- delivery ----------------------------------------------------------------

test('a pi brief lands via herdr\'s confirmed submit over a quiet editor', () => {
  const r = rig({ reads: [PI_IDLE, PI_IDLE], prompt: { status: 0, stdout: '{"result":{}}' } });
  const out = deliver({
    name: 'unit-pi',
    cli: 'pi',
    session: '/tmp/catalyst-verify-pi/session.jsonl',
    text: BRIEF,
    env: r.env,
    options: r.options,
  });
  assert.equal(out.status, 'delivered', out.reason);
  assert.equal(r.calls('agent prompt').length, 1);
  assert.equal(r.calls('agent send-keys').length, 0);
});

test('a pi delivery over a live draft is refused, and the probed character goes back', () => {
  const r = rig({
    agentGet: claudeGetNoSession({ name: 'unit-pi', cwd: '/tmp/catalyst-verify-pi', pane: 'w1:p5' }),
    reads: [PI_DRAFT, PI_DRAFT],
    readsAfterBackspace: [PI_DRAFT_BACKSPACED, PI_DRAFT_BACKSPACED],
    prompt: { status: 0, stdout: '{"result":{}}' },
  });
  const out = deliver({
    name: 'unit-pi',
    cli: 'pi',
    session: '/tmp/catalyst-verify-pi/session.jsonl',
    text: BRIEF,
    env: r.env,
    options: r.options,
  });
  assert.equal(out.status, 'refused', out.reason);
  assert.match(out.reason, /the pi composer already held live input/);
  assert.equal(out.specimen, 'half a thought the user was typing');
  assert.equal(r.calls('agent prompt').length, 0);
  assert.deepEqual(r.calls('pane send-text')[0].slice(2), ['w1:p5', 'g']);
});

test('a pi screen with no editor fails honestly, nothing sent', () => {
  const r = rig({ reads: [PI_STARTING, PI_STARTING], prompt: { status: 0, stdout: '{"result":{}}' } });
  const out = deliver({
    name: 'unit-pi',
    cli: 'pi',
    session: '/tmp/catalyst-verify-pi/session.jsonl',
    text: BRIEF,
    env: r.env,
    options: r.options,
  });
  assert.equal(out.status, 'failed');
  assert.match(out.reason, /could not locate the pi composer/);
  assert.equal(r.calls('agent prompt').length, 0);
});

test('a parked pi paste (herdr stall + chip) is released with Enter and verified working', () => {
  const r = rig({
    agentGet: PI_WORKING_GET,
    reads: [PI_IDLE, PI_IDLE, PI_PARKED_PASTE, PI_PARKED_PASTE],
    readsAfterEnter: [PI_WORKING, PI_WORKING],
    prompt: { status: 1, stdout: '', stderr: HERDR_STALL_STDERR },
  });
  const out = deliver({
    name: 'unit-pi',
    cli: 'pi',
    session: '/tmp/catalyst-verify-pi/session.jsonl',
    text: BRIEF,
    env: r.env,
    options: r.options,
  });
  assert.equal(out.status, 'delivered', out.reason);
  assert.equal(out.attempts, 1);
  assert.deepEqual(r.calls('agent send-keys')[0].slice(2), ['unit-pi', 'enter']);
});

// --- schema ------------------------------------------------------------------

function doc(agent) {
  return {
    dispatch_id: 'pi-schema',
    heartbeat_ms: 600000,
    agents: [
      {
        name: 'unit-pi',
        cwd: '/tmp',
        cli: 'pi',
        model: 'opencode-go/deepseek-v4.1-flash',
        kind: 'unit',
        brief: { mode: 'inline', text: 'x' },
        ...agent,
      },
    ],
  };
}

const errorsOf = (input) => validate(input).errors ?? [];

test('a pi agent needs a thinking level and takes no effort', () => {
  assert.deepEqual(errorsOf(doc({ thinking: 'high' })), []);
  assert.ok(errorsOf(doc({})).includes('agents[0].thinking: required for cli "pi"'));
  assert.ok(errorsOf(doc({ thinking: 'high', effort: 'high' })).includes('agents[0].effort: forbidden for cli "pi"'));
});

test('a pi thinking level outside pi\'s set is refused', () => {
  assert.ok(errorsOf(doc({ thinking: 'ultra' })).some((e) => /thinking: must be one of off, minimal, low, medium, high, xhigh, max/.test(e)));
});

// --- catalog -----------------------------------------------------------------

const TABLE = [
  'provider     model                       context  max-out  thinking  images',
  'mistral      codestral-2508              256K     8.2K     no        no    ',
  'opencode-go  deepseek-v4.1-flash         1.0M     384K     yes       no    ',
  '',
].join('\n');

test('parsePiModelTable reads the pi --list-models table into selectors and providers', () => {
  const catalog = parsePiModelTable(TABLE);
  assert.equal(catalog.ok, true);
  assert.deepEqual([...catalog.providers].sort(), ['mistral', 'opencode-go']);
  assert.ok(catalog.selectors.has('opencode-go/deepseek-v4.1-flash'));
});

test('loadCatalog runs pi --list-models for cli pi', () => {
  let seen;
  const catalog = loadCatalog({
    cli: 'pi',
    execFile: (bin, args) => {
      seen = [bin, ...args];
      return TABLE;
    },
  });
  assert.deepEqual(seen, ['pi', '--list-models']);
  assert.equal(catalog.ok, true);
});

test('a reply without the pi table header leaves the catalog unavailable', () => {
  assert.equal(parsePiModelTable('No models available.\n').ok, false);
  assert.equal(loadCatalog({ cli: 'pi', execFile: () => { throw new Error('ENOENT'); } }).ok, false);
});

test('a pi model the catalog does not list is refused with the nearest id', () => {
  const input = doc({ thinking: 'high', model: 'opencode-go/deepseek-v4-1-flash' });
  input.agents[0].cwd = process.cwd();
  const gate = preflight(input, [], { catalogs: { pi: parsePiModelTable(TABLE) } });
  assert.ok(
    gate.failures.includes('agents[0].model: "opencode-go/deepseek-v4-1-flash" is not in the pi catalog; nearest: opencode-go/deepseek-v4.1-flash'),
    gate.failures.join('\n'),
  );
});
