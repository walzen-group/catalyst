// Machine truth for omp and pi model ids: one catalog read per CLI, reduced to
// the two sets preflight checks. A policy file agreeing with itself does not
// prove an id exists; only the runtime's catalog does.
//   - omp: `omp models --json`, a `models` array of {provider, id, selector}.
//   - pi: `pi --list-models`, a whitespace table headed `provider  model ...`.
//     pi lists only providers it holds credentials for, so a provider missing
//     from it is skipped by preflight like an omp extension provider.

import { execFileSync } from 'node:child_process';

function unavailable() {
  return { selectors: new Set(), providers: new Set(), ok: false };
}

function run(execFile, bin, args) {
  return String(
    execFile(bin, args, {
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    }),
  );
}

function fromOmp(stdout) {
  let reply;
  try {
    reply = JSON.parse(stdout);
  } catch {
    return unavailable();
  }
  if (!Array.isArray(reply?.models)) return unavailable();

  const selectors = new Set();
  const providers = new Set();
  for (const model of reply.models) {
    if (typeof model?.provider !== 'string' || typeof model?.id !== 'string') return unavailable();
    providers.add(model.provider);
    selectors.add(typeof model.selector === 'string' ? model.selector : `${model.provider}/${model.id}`);
  }
  return { selectors, providers, ok: true };
}

/** Parse the `pi --list-models` table: a header row, then one model per row. */
export function parsePiModelTable(stdout) {
  const rows = String(stdout ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
  const header = rows.shift()?.split(/\s+/) ?? [];
  if (header[0] !== 'provider' || header[1] !== 'model') return unavailable();

  const selectors = new Set();
  const providers = new Set();
  for (const row of rows) {
    const [provider, id] = row.split(/\s+/);
    if (!provider || !id) return unavailable();
    providers.add(provider);
    selectors.add(`${provider}/${id}`);
  }
  return { selectors, providers, ok: true };
}

/**
 * Read a CLI's model catalog and return the selectors and providers it lists.
 * A missing binary or an unusable reply is `ok: false`, never a throw: the
 * catalog check stands down instead of refusing every dispatch on a host
 * without that CLI.
 * @param {{cli?: 'omp'|'pi', execFile?: Function, bin?: string}} [options]
 * @returns {{selectors: Set<string>, providers: Set<string>, ok: boolean}}
 */
export function loadCatalog({ cli = 'omp', execFile = execFileSync, bin = cli } = {}) {
  try {
    if (cli === 'pi') return parsePiModelTable(run(execFile, bin, ['--list-models']));
    return fromOmp(run(execFile, bin, ['models', '--json']));
  } catch {
    return unavailable();
  }
}

/** The CLIs whose model ids preflight checks against a catalog. */
export const CATALOG_CLIS = ['omp', 'pi'];
