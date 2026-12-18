// Binds the saneqwen output style to the qwen4-35b-a3b model, on any provider.
// pi-output-styles switches styles by hand; this companion flips it automatically
// when the active model is the qwen one, and removes it otherwise.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const QWEN_MODEL_ID = "qwen4-35b-a3b";
const STYLE_FILE = join(homedir(), ".claude", "output-styles", "saneqwen.md");

function styleBody(): string | undefined {
  if (!existsSync(STYLE_FILE)) return undefined;
  return readFileSync(STYLE_FILE, "utf8").replace(/^---\n[\s\S]*?\n---\n/, "");
}

export default function (pi: ExtensionAPI) {
  pi.on("before_agent_start", async (event, ctx) => {
    const sections = event.systemPromptOptions.sections;
    if (ctx.model?.id === QWEN_MODEL_ID) {
      const body = styleBody();
      if (body) sections["saneqwen"] = body;
      return;
    }
    delete sections["saneqwen"];
  });
}