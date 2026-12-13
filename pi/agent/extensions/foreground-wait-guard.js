// Harness-level agent guard: pi extension in the catalyst pi package
// (catalyst/pi/agent), which ~/.pi/agent/settings.json lists under packages.
// Refuses a foreground `herdr agent wait` from the bash tool while the session
// runs under herdr (HERDR_ENV=1): a blocking wait holds the session on one
// agent while the others go unwatched (incident 2026-08-09-foreground-blocking-wait).
// The same wait through bash_background (bg-jobs.js) passes, since its exit
// resumes the session. pi port of omp's foreground-wait-guard; omp's hub-wait
// rule has no pi counterpart.

// Command invocation, not any mention: `herdr` may carry a path prefix.
const HERDR_AGENT_WAIT = /(^|[;&|(\s"'])([^&;|(\s"']*\/)?herdr[ \t]+agent[ \t]+wait\b/;

export default function (pi) {
	pi.on("tool_call", (event, ctx) => {
		if (process.env.HERDR_ENV !== "1") return undefined;
		if (event?.toolName !== "bash") return undefined;
		const command = typeof event.input?.command === "string" ? event.input.command : "";
		if (!HERDR_AGENT_WAIT.test(command)) return undefined;
		const reason =
			"a foreground herdr agent wait blocks this session (harness guard): run it with the bash_background tool so its exit resumes you";
		ctx?.ui?.notify?.(`BLOCKED: ${reason}`, "warning");
		return { block: true, reason: `BLOCKED: ${reason}` };
	});
}
