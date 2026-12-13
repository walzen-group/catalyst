// Harness-level background jobs: pi extension in the catalyst pi package
// (catalyst/pi/agent), which ~/.pi/agent/settings.json lists under packages.
// pi's bash tool blocks until its command exits. bash_background runs a command
// as a job this session owns and resumes the agent when it exits, the job shape
// Claude Code's run_in_background and omp's background shells give. catalyst's
// settle waits (`herdr agent wait`) rely on it. See docs/settings.md.
import { spawn } from "node:child_process";
import { StringEnum } from "@earendil-works/pi-ai";
import { Type } from "typebox";

const OUTPUT_CAP = 64 * 1024;
const TAIL_LINES = 40;
const STATUS_KEY = "bg-jobs";

const tail = (text, lines = TAIL_LINES) => text.split("\n").slice(-lines).join("\n").trim();

export default function bgJobs(pi) {
	const jobs = new Map();
	let nextId = 1;
	let ui = null;

	const running = () => [...jobs.values()].filter((job) => !job.done);

	// c2d's status reader counts parked shells by matching "· N shells ·" on a
	// settled screen (catalyst-v2-dispatch/src/status.mjs).
	const publish = () => {
		const n = running().length;
		ui?.setStatus(STATUS_KEY, n ? `· ${n} shell${n === 1 ? "" : "s"} ·` : undefined);
	};

	const describe = (job) => {
		const state = job.done ? (job.signal ? `killed (${job.signal})` : `exited ${job.code}`) : "running";
		const label = job.label ? ` [${job.label}]` : "";
		return `#${job.id}${label} pid ${job.pid} ${state}: ${job.command}`;
	};

	pi.on("session_start", (_event, ctx) => {
		ui = ctx.hasUI ? ctx.ui : null;
		publish();
	});

	pi.on("session_shutdown", () => {
		for (const job of running()) {
			job.notify = false;
			job.child?.kill("SIGTERM");
		}
	});

	pi.registerTool({
		name: "bash_background",
		label: "Background bash",
		description:
			"Run a bash command as a background job of this session and return its job id at once. " +
			"When the job exits, a message with its exit code and the tail of its output arrives and " +
			"starts a turn if the session is idle. Use it for blocking waits the session must be " +
			"resumed by, such as `herdr agent wait <name> --timeout <ms>`.",
		promptSnippet: "Run a shell command in the background; its exit resumes the session",
		promptGuidelines: [
			"Use bash_background for any wait or long command whose end should resume you (herdr agent wait, long builds). A command backgrounded with & or nohup inside bash reports its exit to nobody.",
			"Use background_jobs to list bash_background jobs, read a job's output, or kill one.",
		],
		parameters: Type.Object({
			command: Type.String({ description: "Bash command to run in the session's cwd" }),
			label: Type.Optional(Type.String({ description: "Short name shown in job listings" })),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const id = nextId++;
			const child = spawn("bash", ["-c", params.command], {
				cwd: ctx.cwd,
				env: process.env,
				stdio: ["ignore", "pipe", "pipe"],
			});
			const job = {
				id,
				command: params.command,
				label: params.label ?? null,
				pid: child.pid ?? null,
				output: "",
				code: null,
				signal: null,
				done: false,
				notify: true,
				child,
			};
			const append = (chunk) => {
				job.output += chunk.toString();
				if (job.output.length > OUTPUT_CAP) job.output = job.output.slice(-OUTPUT_CAP);
			};
			child.stdout.on("data", append);
			child.stderr.on("data", append);
			child.on("error", (error) => append(`\n${error.message}`));
			child.on("close", (code, signal) => {
				Object.assign(job, { done: true, code, signal, child: null });
				publish();
				if (!job.notify) return;
				pi.sendMessage(
					{
						customType: "background-job",
						content: `Background job ${describe(job)}\n\nLast output:\n${tail(job.output) || "(none)"}`,
						display: true,
						details: { id, code, signal },
					},
					{ triggerTurn: true, deliverAs: "followUp" },
				);
			});
			jobs.set(id, job);
			publish();
			return {
				content: [{ type: "text", text: `Started background job #${id} (pid ${job.pid}). Its exit will resume this session.` }],
				details: { id, pid: job.pid },
			};
		},
	});

	pi.registerTool({
		name: "background_jobs",
		label: "Background jobs",
		description: "List bash_background jobs, read the output of one, or kill one.",
		parameters: Type.Object({
			action: StringEnum(["list", "output", "kill"]),
			id: Type.Optional(Type.Number({ description: "Job id, required for output and kill" })),
		}),
		async execute(_toolCallId, params) {
			const text = (body) => ({ content: [{ type: "text", text: body }], details: {} });
			if (params.action === "list") {
				return text(jobs.size ? [...jobs.values()].map(describe).join("\n") : "No background jobs.");
			}
			const job = jobs.get(params.id);
			if (!job) return text(`No background job #${params.id}.`);
			if (params.action === "output") return text(`${describe(job)}\n\n${job.output || "(no output yet)"}`);
			if (job.done) return text(`${describe(job)}; nothing to kill.`);
			job.notify = false;
			job.child?.kill("SIGTERM");
			return text(`Sent SIGTERM to job #${job.id}.`);
		},
	});
}
