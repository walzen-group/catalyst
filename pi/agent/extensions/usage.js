// Provider usage for the status line: the quota windows (or daily totals) of the active
// model's provider, published on pi's event bus for footer.js to draw as its usage
// segment. pi has no usage reporting of its own, so this replaces omp's built-in `usage`
// segment and the kimi-usage and neuralwatt-usage widgets.
//
// Covered providers: opencode-go, openai-codex, kimi-coding, neuralwatt. Credentials
// come from ctx.modelRegistry.getProviderAuth, so pi resolves logins, OAuth refresh, and
// the neuralwatt `!command` key from models.json; no credential path lives here.
//
// Event: "catalyst:usage" carries { provider, windows: [{ label, pct, resetAt }] } or
// { provider, text }, or null when the active provider has no usage to show.
// "catalyst:usage:request" makes this extension re-emit its last value, so a footer
// that subscribes late still gets one.

const REFRESH_MS = 180_000;
// Floor between fetches triggered by finished runs, so a busy session polls at most twice a minute.
const MIN_GAP_MS = 30_000;
const FETCH_TIMEOUT_MS = 10_000;

function num(value) {
	const n = Number(value);
	return Number.isFinite(n) ? n : undefined;
}

async function getJson(url, headers) {
	const response = await fetch(url, {
		headers: { Accept: "application/json", ...headers },
		signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
	});
	if (!response.ok) return null;
	return response.json();
}

// GET /zen/go/v1/usage: first-party but undocumented. Each window carries a floored
// percent (0-100) and an ISO resetsAt; malformed windows are skipped.
async function opencodeGo(auth) {
	if (!auth.apiKey) return null;
	const base = (process.env.OPENCODE_GO_USAGE_URL || "https://opencode.ai/zen/go").replace(/\/+$/, "");
	const data = await getJson(`${base}/v1/usage`, { Authorization: `Bearer ${auth.apiKey}` });
	const usage = data?.usage;
	if (!usage) return null;
	const windows = [];
	for (const [key, label] of [
		["rolling", "5h"],
		["weekly", "7d"],
		["monthly", "mo"],
	]) {
		const pct = num(usage[key]?.percent);
		if (pct === undefined) continue;
		const resetAt = Date.parse(usage[key]?.resetsAt);
		windows.push({ label, pct, resetAt: Number.isFinite(resetAt) ? resetAt : undefined });
	}
	return windows.length ? { windows } : null;
}

function codexAccountId(token) {
	try {
		const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
		return payload?.["https://api.openai.com/auth"]?.chatgpt_account_id;
	} catch {
		return undefined;
	}
}

function windowLabel(seconds) {
	if (!seconds) return "?";
	const hours = seconds / 3600;
	if (hours >= 24 && Number.isInteger(hours / 24)) return `${hours / 24}d`;
	if (Number.isInteger(hours)) return `${hours}h`;
	return `${Math.round(seconds / 60)}m`;
}

// GET chatgpt.com/backend-api/wham/usage with the ChatGPT OAuth token; the primary and
// secondary windows are the 5h and weekly Codex limits.
async function openaiCodex(auth) {
	if (!auth.apiKey) return null;
	const headers = { Authorization: `Bearer ${auth.apiKey}` };
	const accountId = codexAccountId(auth.apiKey);
	if (accountId) headers["ChatGPT-Account-Id"] = accountId;
	const data = await getJson("https://chatgpt.com/backend-api/wham/usage", headers);
	const limit = data?.rate_limit;
	if (!limit) return null;
	const windows = [];
	for (const w of [limit.primary_window, limit.secondary_window]) {
		const pct = num(w?.used_percent);
		if (pct === undefined) continue;
		const resetAt = num(w.reset_at);
		const after = num(w.reset_after_seconds);
		windows.push({
			label: windowLabel(num(w.limit_window_seconds)),
			pct,
			resetAt: resetAt ? (resetAt > 1e12 ? resetAt : resetAt * 1000) : after ? Date.now() + after * 1000 : undefined,
		});
	}
	return windows.length ? { windows } : null;
}

function kimiWindowMs(window) {
	const duration = num(window?.duration);
	if (duration === undefined) return undefined;
	const unit = String(window?.timeUnit || "").toUpperCase();
	if (unit.includes("MINUTE")) return duration * 60_000;
	if (unit.includes("HOUR")) return duration * 3_600_000;
	if (unit.includes("DAY")) return duration * 86_400_000;
	if (unit.includes("SECOND")) return duration * 1_000;
	return undefined;
}

function kimiWindow(label, detail) {
	const used = num(detail?.used);
	const limit = num(detail?.limit);
	if (used === undefined || !limit) return null;
	const resetAt = Date.parse(detail?.resetTime);
	return { label, pct: Math.round((used / limit) * 100), resetAt: Number.isFinite(resetAt) ? resetAt : undefined };
}

// GET /coding/v1/usages: the session window is the shortest entry in limits[], the
// account quota sits in the top-level usage object.
async function kimiCoding(auth) {
	if (!auth.apiKey) return null;
	const base = (process.env.KIMI_CODE_BASE_URL || "https://api.kimi.com/coding/v1").replace(/\/+$/, "");
	const data = await getJson(`${base}/usages`, { Authorization: `Bearer ${auth.apiKey}`, "User-Agent": "KimiCLI/1.0" });
	if (!data) return null;
	let session;
	let sessionMs;
	for (const entry of Array.isArray(data.limits) ? data.limits : []) {
		const ms = kimiWindowMs(entry?.window);
		if (ms !== undefined && (sessionMs === undefined || ms < sessionMs)) {
			sessionMs = ms;
			session = entry;
		}
	}
	const windows = [];
	if (session?.detail) {
		const w = kimiWindow(windowLabel(sessionMs / 1000), session.detail);
		if (w) windows.push(w);
	}
	const quota = kimiWindow("quota", data.usage);
	if (quota) windows.push(quota);
	return windows.length ? { windows } : null;
}

// GET /v1/usage/energy: today's request count and energy, the nw-usage script's output.
async function neuralwatt(auth) {
	if (!auth.apiKey) return null;
	const base = (process.env.NEURALWATT_BASE_URL || "https://api.neuralwatt.com/v1").replace(/\/+$/, "");
	const data = await getJson(`${base}/usage/energy`, { Authorization: `Bearer ${auth.apiKey}` });
	const today = Array.isArray(data?.daily) ? data.daily[0] : undefined;
	if (!today) return null;
	const parts = [];
	const requests = num(today.requests);
	if (requests !== undefined) parts.push(`↗${requests}`);
	const kwh = num(today.energy_kwh);
	if (kwh !== undefined) parts.push(`⚡${Math.round(kwh * 1000)}Wh`);
	return parts.length ? { text: parts.join(" ") } : null;
}

const FETCHERS = {
	"opencode-go": opencodeGo,
	"openai-codex": openaiCodex,
	"kimi-coding": kimiCoding,
	neuralwatt,
};

export default function usage(pi) {
	let last = null;
	let timer;
	let inFlight = false;
	let fetchedAt = 0;
	let ctxRef;

	const publish = (value) => {
		last = value;
		pi.events.emit("catalyst:usage", value);
	};

	const refresh = async ({ force = true } = {}) => {
		const ctx = ctxRef;
		const provider = ctx?.model?.provider;
		const fetcher = provider ? FETCHERS[provider] : undefined;
		if (!fetcher) {
			if (last) publish(null);
			return;
		}
		if (inFlight) return;
		if (!force && last?.provider === provider && Date.now() - fetchedAt < MIN_GAP_MS) return;
		inFlight = true;
		fetchedAt = Date.now();
		try {
			const result = await ctx.modelRegistry.getProviderAuth(provider);
			const report = result ? await fetcher(result.auth ?? {}) : null;
			// A transient failure keeps the last good report for the same provider.
			if (report) publish({ provider, ...report });
			else if (last?.provider !== provider) publish(null);
		} catch {
			if (last?.provider !== provider) publish(null);
		} finally {
			inFlight = false;
		}
	};

	pi.events.on("catalyst:usage:request", () => pi.events.emit("catalyst:usage", last));

	pi.on("session_start", async (_event, ctx) => {
		if (!ctx.hasUI) return;
		ctxRef = ctx;
		clearInterval(timer);
		timer = setInterval(() => refresh(), REFRESH_MS);
		timer.unref?.();
		await refresh();
	});
	pi.on("model_select", async (_event, ctx) => {
		ctxRef = ctx;
		await refresh();
	});
	pi.on("agent_settled", async (_event, ctx) => {
		ctxRef = ctx;
		await refresh({ force: false });
	});
	pi.on("session_shutdown", () => {
		clearInterval(timer);
		timer = undefined;
		ctxRef = undefined;
	});
}
