// Shows context usage as tokens over window (e.g. 200k/512k) in the footer
// status line, which the built-in footer renders as a percentage.
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

function fmt(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1e6) return `${Math.round(n / 1e3)}k`;
  return `${(n / 1e6).toFixed(1)}M`;
}

function update(ctx: ExtensionContext): void {
  const usage = ctx.getContextUsage();
  if (usage && usage.tokens !== null) {
    ctx.ui.setStatus("ctx", `${fmt(usage.tokens)}/${fmt(usage.contextWindow)}`);
  }
}

export default function (pi: ExtensionAPI) {
  pi.on("turn_end", (_event, ctx) => update(ctx));
  pi.on("session_start", (_event, ctx) => update(ctx));
}