// Status line footer, the pi port of omp's custom statusLine preset (powerline separator).
// Left: pi, model and thinking level, path, git. Right: provider usage (from usage.js),
// cache hit, tokens in and out, output rate, cache read, cost, context percent, agent
// time, clock. Both halves share one line when they fit and split onto two otherwise.
// Statuses other extensions set with ctx.ui.setStatus get a line of their own, as in
// pi's built-in footer.

import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

const SEP = "  ";

// Segment colors as pi theme tokens (dark.json lists them), so the footer follows the
// theme chosen in /settings. Gauges (usage, context) shade from success to error.
const COLOR = {
	pi: "accent",
	model: "syntaxVariable",
	path: "mdLink",
	branch: "syntaxString",
	label: "dim",
	cacheHit: "syntaxFunction", // 40 to 80 percent; above is success, below muted
	tokenIn: "mdLink",
	tokenOut: "success",
	tokenRate: "syntaxVariable",
	cacheRead: "muted",
	cost: "thinkingXhigh",
	timeSpent: "accent",
	time: "muted",
};

// Used percent: success below 50, syntaxString to 80, warning to the limit, error past it.
const gauge = (pct, limit = 100) =>
	pct >= limit ? "error" : pct >= 80 ? "warning" : pct >= 50 ? "syntaxString" : "success";

const PATH_MAX = 50;
const GIT_REFRESH_MS = 15_000;
const CLOCK_TICK_MS = 30_000;

function fmtTokens(n) {
	if (n < 1000) return `${n}`;
	if (n < 10_000) return `${(n / 1000).toFixed(1)}k`;
	if (n < 1_000_000) return `${Math.round(n / 1000)}k`;
	return `${(n / 1_000_000).toFixed(1)}M`;
}

function fmtDuration(ms) {
	const mins = Math.round(ms / 60_000);
	if (mins < 1) return `${Math.max(0, Math.round(ms / 1000))}s`;
	if (mins < 60) return `${mins}m`;
	const hours = Math.floor(mins / 60);
	if (hours < 48) return `${hours}h${mins % 60 ? `${mins % 60}m` : ""}`;
	return `${Math.floor(hours / 24)}d${hours % 24 ? `${hours % 24}h` : ""}`;
}

// ~/a/b/c/d → ~/a/…/d once the path passes PATH_MAX, keeping the first and last parts.
function abbreviatePath(cwd) {
	const home = process.env.HOME;
	let path = home && (cwd === home || cwd.startsWith(`${home}/`)) ? `~${cwd.slice(home.length)}` : cwd;
	if (path.length <= PATH_MAX) return path;
	const parts = path.split("/");
	while (parts.length > 3 && parts.join("/").length > PATH_MAX - 2) parts.splice(2, 1);
	path = [...parts.slice(0, 2), "…", ...parts.slice(2)].join("/");
	return path.length > PATH_MAX ? `…${path.slice(-(PATH_MAX - 1))}` : path;
}

// Porcelain v1: XY per line, X the index state, Y the worktree state, "??" untracked.
function parseGitStatus(stdout) {
	let staged = 0;
	let unstaged = 0;
	let untracked = 0;
	for (const line of stdout.split("\n")) {
		if (line.length < 2) continue;
		const x = line[0];
		const y = line[1];
		if (x === "?" && y === "?") untracked++;
		else {
			if (x !== " ") staged++;
			if (y !== " ") unstaged++;
		}
	}
	return { staged, unstaged, untracked };
}

function sessionStats(entries) {
	const totals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
	let cacheHit;
	const add = (u) => {
		if (!u) return;
		totals.input += u.input || 0;
		totals.output += u.output || 0;
		totals.cacheRead += u.cacheRead || 0;
		totals.cacheWrite += u.cacheWrite || 0;
		totals.cost += u.cost?.total || 0;
	};
	for (const entry of entries) {
		if (entry.type === "usage") add(entry.usage);
		else if (entry.type === "message" && entry.message.role === "assistant") {
			const u = entry.message.usage;
			add(u);
			const prompt = (u?.input || 0) + (u?.cacheRead || 0) + (u?.cacheWrite || 0);
			cacheHit = prompt > 0 ? (u.cacheRead / prompt) * 100 : undefined;
		} else if (entry.type === "message" && entry.message.role === "toolResult") add(entry.message.usage);
		else if (entry.type === "branch_summary" || entry.type === "compaction") add(entry.usage);
	}
	return { totals, cacheHit };
}

export default function footer(pi) {
	let usage = null;
	let git = null;
	let rate;
	let messageStartedAt;
	let agentStartedAt;
	let agentMs = 0;
	let requestRender = () => {};
	let timers = [];

	const clearTimers = () => {
		for (const t of timers) clearInterval(t);
		timers = [];
	};

	pi.events.on("catalyst:usage", (value) => {
		usage = value;
		requestRender();
	});

	const refreshGit = async (cwd) => {
		const result = await pi.exec("git", ["status", "--porcelain=v1", "--untracked-files=normal"], {
			cwd,
			timeout: 5000,
		});
		git = result.code === 0 ? parseGitStatus(result.stdout) : null;
		requestRender();
	};

	pi.on("message_start", (event) => {
		if (event.message?.role === "assistant") messageStartedAt = Date.now();
	});
	pi.on("message_end", (event) => {
		const out = event.message?.role === "assistant" ? event.message.usage?.output : undefined;
		if (out && messageStartedAt) {
			const secs = (Date.now() - messageStartedAt) / 1000;
			if (secs > 0.2) rate = out / secs;
		}
		messageStartedAt = undefined;
	});
	// agent_start fires per low-level run and a retry or follow-up starts another before
	// agent_settled, so the clock starts once per settled stretch.
	pi.on("agent_start", () => {
		agentStartedAt ??= Date.now();
	});
	pi.on("agent_settled", (_event, ctx) => {
		if (agentStartedAt) agentMs += Date.now() - agentStartedAt;
		agentStartedAt = undefined;
		refreshGit(ctx.cwd).catch(() => {});
	});
	pi.on("session_shutdown", () => {
		clearTimers();
		requestRender = () => {};
	});

	pi.on("session_start", async (_event, ctx) => {
		if (!ctx.hasUI) return;
		clearTimers();

		ctx.ui.setFooter((tui, theme, footerData) => {
			requestRender = () => tui.requestRender();
			const unsubBranch = footerData.onBranchChange(() => {
				refreshGit(ctx.cwd).catch(() => {});
				tui.requestRender();
			});
			let cache;

			const stats = () => {
				const sm = ctx.sessionManager;
				const key = `${sm.getSessionId()}:${sm.getLeafId()}:${sm.getEntryCount()}`;
				if (cache?.key !== key) cache = { key, ...sessionStats(sm.getEntries()) };
				return cache;
			};

			const seg = {
				pi: () => theme.bold(theme.fg(COLOR.pi, "π")),
				model: () => {
					const model = ctx.model;
					if (!model) return theme.fg("dim", "no model");
					let text = theme.bold(theme.fg(COLOR.model, model.id));
					if (model.reasoning) {
						const level = pi.getThinkingLevel() || "off";
						const token = `thinking${level[0].toUpperCase()}${level.slice(1)}`;
						text += theme.fg("dim", " · ") + theme.fg(token, level);
					}
					return text;
				},
				path: () => theme.fg(COLOR.path, abbreviatePath(ctx.cwd)),
				git: () => {
					const branch = footerData.getGitBranch();
					if (!branch) return "";
					let text = theme.fg(COLOR.branch, ` ${branch}`);
					if (git?.staged) text += theme.fg("success", ` +${git.staged}`);
					if (git?.unstaged) text += theme.fg("warning", ` ~${git.unstaged}`);
					if (git?.untracked) text += theme.fg("dim", ` ?${git.untracked}`);
					return text;
				},
				usage: () => {
					if (!usage || usage.provider !== ctx.model?.provider) return "";
					if (usage.text) return theme.fg("muted", usage.text);
					return usage.windows
						.map((w) => {
							const color = gauge(w.pct);
							const reset = w.resetAt && w.resetAt > Date.now() ? ` ${fmtDuration(w.resetAt - Date.now())}` : "";
							return theme.fg(COLOR.label, `${w.label} `) + theme.fg(color, `${Math.round(w.pct)}%`) + theme.fg(COLOR.label, reset);
						})
						.join(theme.fg("dim", " · "));
				},
				cacheHit: () => {
					const { cacheHit } = stats();
					if (cacheHit === undefined) return "";
					const color = cacheHit >= 80 ? "success" : cacheHit >= 40 ? COLOR.cacheHit : "muted";
					return theme.fg(color, `⚡${cacheHit.toFixed(0)}%`);
				},
				tokenIn: () => (stats().totals.input ? theme.fg(COLOR.tokenIn, `↑${fmtTokens(stats().totals.input)}`) : ""),
				tokenOut: () => (stats().totals.output ? theme.fg(COLOR.tokenOut, `↓${fmtTokens(stats().totals.output)}`) : ""),
				tokenRate: () => (rate ? theme.fg(COLOR.tokenRate, `${Math.round(rate)}`) + theme.fg(COLOR.label, " tok/s") : ""),
				cacheRead: () => (stats().totals.cacheRead ? theme.fg(COLOR.cacheRead, `R${fmtTokens(stats().totals.cacheRead)}`) : ""),
				cost: () => (stats().totals.cost ? theme.fg(COLOR.cost, `$${stats().totals.cost.toFixed(3)}`) : ""),
				contextPct: () => {
					const usageNow = ctx.getContextUsage();
					const window = usageNow?.contextWindow ?? ctx.model?.contextWindow ?? 0;
					if (!window) return "";
					const pct = usageNow?.percent;
					const tokens = usageNow?.tokens;
					const text = `${tokens == null ? "?" : fmtTokens(tokens)}/${fmtTokens(window)}`;
					const color = pct == null ? "dim" : gauge(pct, 90);
					return theme.fg(color, text);
				},
				timeSpent: () => {
					const ms = agentMs + (agentStartedAt ? Date.now() - agentStartedAt : 0);
					return ms ? theme.fg(COLOR.timeSpent, `⏱ ${fmtDuration(ms)}`) : "";
				},
				time: () => {
					const now = new Date();
					return theme.fg(COLOR.time, `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`);
				},
			};

			const LEFT = ["pi", "model", "path", "git"];
			const RIGHT = [
				"usage",
				"cacheHit",
				"tokenIn",
				"tokenOut",
				"tokenRate",
				"cacheRead",
				"cost",
				"contextPct",
				"timeSpent",
				"time",
			];
			const join = (names) => {
				const sep = theme.fg("dim", SEP);
				return names
					.map((name) => {
						try {
							return seg[name]();
						} catch {
							return "";
						}
					})
					.filter(Boolean)
					.join(sep);
			};

			return {
				dispose() {
					unsubBranch();
				},
				invalidate() {
					cache = undefined;
				},
				render(width) {
					const left = join(LEFT);
					const right = join(RIGHT);
					const lw = visibleWidth(left);
					const rw = visibleWidth(right);
					const lines = [];
					if (lw + rw + 2 <= width) {
						lines.push(left + " ".repeat(width - lw - rw) + right);
					} else {
						lines.push(truncateToWidth(left, width, theme.fg("dim", "…")));
						const r = truncateToWidth(right, width, theme.fg("dim", "…"));
						lines.push(" ".repeat(Math.max(0, width - visibleWidth(r))) + r);
					}
					const statuses = [...footerData.getExtensionStatuses().entries()]
						.sort(([a], [b]) => a.localeCompare(b))
						.map(([, text]) => text.replace(/[\r\n\t]+/g, " ").trim())
						.filter(Boolean);
					if (statuses.length) lines.push(truncateToWidth(statuses.join(" "), width, theme.fg("dim", "…")));
					return lines;
				},
			};
		});

		pi.events.emit("catalyst:usage:request", null);
		refreshGit(ctx.cwd).catch(() => {});
		const gitTimer = setInterval(() => refreshGit(ctx.cwd).catch(() => {}), GIT_REFRESH_MS);
		const clockTimer = setInterval(() => requestRender(), CLOCK_TICK_MS);
		gitTimer.unref?.();
		clockTimer.unref?.();
		timers.push(gitTimer, clockTimer);
	});
}
