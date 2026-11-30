// Portado de paseo-ci (~/src/paseo-ci: shared/ci.ts y server/forges.ts): mismas regex, mismo TTL.
// El worker lee el forge con sus propias credenciales (gh login, BITBUCKET_*): sin zod ni RPC.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

export type Forge = "github" | "bitbucket";
export type CheckState = "pending" | "success" | "failure" | "none";
export type PrRef = { forge: Forge; repo: string; number: number };

export type CiStatus = {
  title: string;
  url: string;
  prState: string;
  branch: string;
  state: CheckState;
  checks: Array<{
    name: string;
    workflow: string;
    state: CheckState;
    detail: string; // the forge's own word: IN_PROGRESS, FAILURE, SKIPPED…
    url: string;
    startedAt: string | null;
    completedAt: string | null;
  }>;
  error: string | null;
};

const gh = (repo: string, n: string): PrRef => ({ forge: "github", repo, number: +n });
const R = "([\\w.-]+\\/[\\w.-]+)";

// A mention is any reference; a strong one says the PR is the agent's own: its `ESPERA: ci|merge|review` line, the
// checks or merge it runs, or the URL `gh pr create` printed. Agents also cite PRs they only read (`gh pr view`, «ya
// fusionados en master»): the last strong reference wins over any later mention.
const STRONG: Array<[RegExp, (m: RegExpExecArray) => PrRef]> = [
  [new RegExp(`ESPERA:\\s*(?:ci|merge|review)\\s+${R}#(\\d+)`, "g"), (m) => gh(m[1], m[2])],
  [new RegExp(`gh pr (?:checks|merge) (\\d+)\\b[^\\n"]*?(?:-R|--repo)[ =]${R}`, "g"), (m) => gh(m[2], m[1])],
];
const URLS: Array<[RegExp, (m: RegExpExecArray) => PrRef]> = [
  [new RegExp(`github\\.com\\/${R}\\/pull\\/(\\d+)`, "g"), (m) => gh(m[1], m[2])],
  [new RegExp(`bitbucket\\.org\\/${R}\\/pull-requests\\/(\\d+)`, "g"), (m) => ({ forge: "bitbucket", repo: m[1], number: +m[2] })],
];
const MENTIONS: Array<[RegExp, (m: RegExpExecArray) => PrRef]> = [
  ...URLS,
  [new RegExp(`gh pr \\w+ (\\d+)\\b[^\\n"]*?(?:-R|--repo)[ =]${R}`, "g"), (m) => gh(m[2], m[1])],
  [new RegExp(`(?<![\\w./-])${R}#(\\d+)\\b`, "g"), (m) => gh(m[1], m[2])],
];

function last(text: string, patterns: Array<[RegExp, (m: RegExpExecArray) => PrRef]>): PrRef | null {
  let best: { at: number; ref: PrRef } | null = null;
  for (const [re, make] of patterns) {
    for (const m of text.matchAll(re)) {
      if (!best || m.index! >= best.at) best = { at: m.index!, ref: make(m as RegExpExecArray) };
    }
  }
  return best?.ref ?? null;
}

/** The pull request a piece of text points at: its last strong reference, else its last mention. */
export function lastPrRef(text: string): { ref: PrRef; strong: boolean } | null {
  const strong = last(text, /gh pr create/.test(text) ? [...STRONG, ...URLS] : STRONG);
  if (strong) return { ref: strong, strong: true };
  const mention = last(text, MENTIONS);
  return mention ? { ref: mention, strong: false } : null;
}

export function overall(checks: ReadonlyArray<{ state: CheckState }>): CheckState {
  if (checks.some((c) => c.state === "failure")) return "failure";
  if (checks.some((c) => c.state === "pending")) return "pending";
  return checks.length ? "success" : "none";
}

/** The item's colour: yellow while checks run, red when one failed, green once green or merged; none when unknown. */
export type Tone = "pending" | "failure" | "success" | null;
export function tone(ci: CiStatus | null): Tone {
  if (!ci || ci.error) return null;
  if (ci.prState === "MERGED") return "success";
  return ci.state === "none" ? null : ci.state;
}

export const GLYPH: Record<CheckState, string> = { success: "✓", failure: "✗", pending: "◐", none: "·" };

/** The item's short label: `#1821 ◐ 3/7`, `#1821 ✓`, `#1821 ✗ 2`. */
export function pillLabel(ref: PrRef, ci: CiStatus | null): string {
  const head = `#${ref.number}`;
  if (!ci) return head;
  if (ci.error) return `${head} ?`;
  if (ci.prState === "MERGED") return `${head} fusionado`;
  const done = ci.checks.filter((c) => c.state !== "pending").length;
  const failed = ci.checks.filter((c) => c.state === "failure").length;
  if (ci.state === "pending") return `${head} ${GLYPH.pending} ${done}/${ci.checks.length}`;
  if (ci.state === "failure") return `${head} ${GLYPH.failure} ${failed}`;
  return `${head} ${GLYPH[ci.state]}`;
}

const OK = new Set(["SUCCESS", "NEUTRAL", "SKIPPED", "SUCCESSFUL"]);
const PENDING = new Set(["PENDING", "EXPECTED", "QUEUED", "IN_PROGRESS", "WAITING", "REQUESTED", "INPROGRESS"]);
const stateOf = (word: string): CheckState => (OK.has(word) ? "success" : PENDING.has(word) ? "pending" : "failure");

type Check = CiStatus["checks"][number];

interface GhRollupItem {
  __typename: "CheckRun" | "StatusContext";
  name?: string;
  context?: string;
  workflowName?: string;
  status?: string;
  conclusion?: string;
  state?: string;
  detailsUrl?: string;
  targetUrl?: string;
  startedAt?: string;
  completedAt?: string;
}

/** Normalises one entry of GitHub's statusCheckRollup (a CheckRun of Actions, or a commit StatusContext). */
export function ghCheck(i: GhRollupItem): Check {
  const run = i.__typename === "CheckRun";
  const word = run ? (i.status === "COMPLETED" ? (i.conclusion ?? "") : (i.status ?? "")) : (i.state ?? "");
  const started = i.startedAt && !i.startedAt.startsWith("0001") ? i.startedAt : null;
  const completed = i.completedAt && !i.completedAt.startsWith("0001") ? i.completedAt : null;
  return {
    name: (run ? i.name : i.context) ?? "",
    workflow: i.workflowName ?? "",
    state: stateOf(word),
    detail: word,
    url: (run ? i.detailsUrl : i.targetUrl) ?? "",
    startedAt: started,
    completedAt: completed,
  };
}

async function github(ref: PrRef): Promise<CiStatus> {
  const { stdout } = await run(
    "gh",
    ["pr", "view", String(ref.number), "-R", ref.repo, "--json", "title,url,state,headRefName,statusCheckRollup"],
    { env: process.env, timeout: 20_000 },
  );
  const pr = JSON.parse(stdout) as { title: string; url: string; state: string; headRefName: string; statusCheckRollup: GhRollupItem[] };
  const checks = pr.statusCheckRollup.map(ghCheck);
  return { title: pr.title, url: pr.url, prState: pr.state, branch: pr.headRefName, state: overall(checks), checks, error: null };
}

// Bitbucket Cloud: a Bearer access token (BITBUCKET_TOKEN) or an app password (BITBUCKET_USERNAME + BITBUCKET_APP_PASSWORD);
// with neither, only public repositories answer.
function bitbucketAuth(): Record<string, string> {
  const e = process.env;
  if (e.BITBUCKET_TOKEN) return { Authorization: `Bearer ${e.BITBUCKET_TOKEN}` };
  if (e.BITBUCKET_USERNAME && e.BITBUCKET_APP_PASSWORD)
    return { Authorization: `Basic ${Buffer.from(`${e.BITBUCKET_USERNAME}:${e.BITBUCKET_APP_PASSWORD}`).toString("base64")}` };
  return {};
}

async function bitbucket(ref: PrRef): Promise<CiStatus> {
  const base = `https://api.bitbucket.org/2.0/repositories/${ref.repo}/pullrequests/${ref.number}`;
  const get = async (url: string): Promise<any> => {
    const res = await fetch(url, { headers: { Accept: "application/json", ...bitbucketAuth() }, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`Bitbucket ${res.status}${res.status === 401 || res.status === 404 ? " (¿falta BITBUCKET_TOKEN en el worker?)" : ""}`);
    return (await res.json()) as any;
  };
  const [pr, statuses] = await Promise.all([get(base), get(`${base}/statuses?pagelen=100`)]);
  const checks: Check[] = (statuses.values as Array<Record<string, string>>).map((s) => ({
    name: s.name || s.key,
    workflow: "",
    state: stateOf(s.state),
    detail: s.state,
    url: s.url ?? "",
    startedAt: s.created_on ?? null,
    completedAt: s.state === "INPROGRESS" ? null : (s.updated_on ?? null),
  }));
  return {
    title: pr.title,
    url: pr.links?.html?.href ?? "",
    prState: pr.state === "FULFILLED" ? "MERGED" : pr.state,
    branch: pr.source?.branch?.name ?? "",
    state: overall(checks),
    checks,
    error: null,
  };
}

const TTL_MS = 15_000;
const cache = new Map<string, { at: number; value: Promise<CiStatus> }>();

/** One read per pull request every 15 s. Failures come back as `error`, not thrown. */
export function readCi(ref: PrRef): Promise<CiStatus> {
  const key = `${ref.forge}:${ref.repo}#${ref.number}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  for (const [k, v] of cache) if (Date.now() - v.at >= TTL_MS) cache.delete(k);
  const value = (ref.forge === "github" ? github(ref) : bitbucket(ref)).catch(
    (e: Error): CiStatus => ({ title: "", url: "", prState: "", branch: "", state: "none", checks: [], error: String(e.message).slice(0, 300) }),
  );
  cache.set(key, { at: Date.now(), value });
  return value;
}
