// Binds the saneqwen output style to the qwen4-35b-a3b model, on any provider.
// pi-output-styles owns the /style command and the status line; this companion
// links the style file into the plugin's user styles dir, flips the plugin's
// saved active style to match the model, and injects the style marker into the
// system prompt itself when the model is qwen. Injecting here removes the
// dependency on the plugin reading the state file after this handler writes it,
// so the style lands on the first turn regardless of handler order. The plugin
// dedupes on the same marker, so it will not apply the style twice.
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const QWEN_MODEL_ID = "qwen4-35b-a3b";
const STYLE_NAME = "saneqwen";
const MARKER = `<!-- pi-output-styles:${STYLE_NAME} -->`;
const STYLE_FILE = join(homedir(), ".claude", "output-styles", "saneqwen.md");
const PLUGIN_STYLES_DIR = join(homedir(), ".omp", "agent", "output-styles");
const PLUGIN_STATE = join(homedir(), ".omp", "agent", "pi-output-styles.json");

function linkStyle(): void {
  const link = join(PLUGIN_STYLES_DIR, "saneqwen.md");
  if (existsSync(link)) return;
  mkdirSync(PLUGIN_STYLES_DIR, { recursive: true });
  symlinkSync(STYLE_FILE, link);
}

// Appends the style marker and body to the system prompt when absent. The
// plugin's applyStyleReplace skips a prompt that already carries the marker, so
// this is the single source of the style on qwen turns.
function withStyle(base: string): string {
  if (base.includes(MARKER)) return base;
  let body = "";
  try {
    body = readFileSync(STYLE_FILE, "utf8").trim();
  } catch {
    return base;
  }
  if (body.length === 0) return base;
  return `${base}\n\n${MARKER}\n${body}`;
}

// Writes the plugin's state file only when the value would change, so a qwen
// session does not rewrite it every turn. A missing or unparseable file starts
// from empty; this companion owns the active key now.
function syncActive(want: string | null): void {
  let state: Record<string, unknown> = {};
  try {
    state = JSON.parse(readFileSync(PLUGIN_STATE, "utf8"));
  } catch {
    // missing or unparseable: start from empty
  }
  const cur = typeof state.active === "string" ? state.active : null;
  if (cur === want) return;
  if (want === null) delete state.active;
  else state.active = want;
  mkdirSync(dirname(PLUGIN_STATE), { recursive: true });
  writeFileSync(PLUGIN_STATE, JSON.stringify(state, null, 2) + "\n");
}

export default function (pi: ExtensionAPI) {
  pi.on("before_agent_start", (event, ctx) => {
    linkStyle();
    const isQwen = ctx.model?.id === QWEN_MODEL_ID;
    syncActive(isQwen ? STYLE_NAME : null);
    if (!isQwen) return;
    return { systemPrompt: withStyle(event.systemPrompt ?? "") };
  });
}