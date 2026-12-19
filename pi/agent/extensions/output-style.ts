// Binds the saneqwen output style to the qwen4-35b-a3b model, on any provider.
// pi-output-styles owns the /style command and does the prompt injection; this
// companion only flips the plugin's saved active style when the active model is
// the qwen one, and clears it otherwise, and links the style file into the
// plugin's user styles dir so /style lists and reports it.
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const QWEN_MODEL_ID = "qwen4-35b-a3b";
const STYLE_FILE = join(homedir(), ".claude", "output-styles", "saneqwen.md");
const PLUGIN_STYLES_DIR = join(homedir(), ".omp", "agent", "output-styles");
const PLUGIN_STATE = join(homedir(), ".omp", "agent", "pi-output-styles.json");

function linkStyle(): void {
  const link = join(PLUGIN_STYLES_DIR, "saneqwen.md");
  if (existsSync(link)) return;
  mkdirSync(PLUGIN_STYLES_DIR, { recursive: true });
  symlinkSync(STYLE_FILE, link);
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
  pi.on("before_agent_start", (_event, ctx) => {
    linkStyle();
    syncActive(ctx.model?.id === QWEN_MODEL_ID ? "saneqwen" : null);
  });
}