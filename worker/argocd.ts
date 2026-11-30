// Portado de paseo-argocd (~/src/paseo-argocd: shared/argocd.ts y server/cluster.ts): mismas regex, mismo TTL.
// El worker lee el clúster con su propio kubeconfig (la status bar es local); sin zod ni RPC: no hay cliente.
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { promisify } from "node:util";

const run = promisify(execFile);
const NS = "argocd";
const env = { ...process.env, KUBECONFIG: process.env.KUBECONFIG ?? `${homedir()}/.kube/config` };

export type DeployStatus = {
  sync: string; // Synced | OutOfSync | Unknown
  health: string; // Healthy | Progressing | Degraded | Suspended | Missing | Unknown
  operation: string; // Running | Succeeded | Failed | Error | Terminated | "" (no operation yet)
  revision: string;
  message: string;
  startedAt: string | null;
  completedAt: string | null;
  resources: Array<{ key: string; sync: string; health: string; message: string }>;
  error: string | null;
};

const NAME = "([a-z0-9](?:[-a-z0-9.]*[a-z0-9])?)";

// A session names its app when it deploys or watches it: `argocd app sync paseo`, `ESPERA: argocd paseo`,
// `kubectl [get|describe|wait] application(s) paseo … argocd` (either argument order), or the UI link.
const APP_PATTERNS: RegExp[] = [
  new RegExp(`argocd app (?:sync|get|wait|diff|rollback|delete) ${NAME}\\b`, "g"),
  new RegExp(`ESPERA:\\s*argocd ${NAME}\\b`, "g"),
  new RegExp(`kubectl[^"\\n]*?\\b(?:get|describe|wait) (?:applications?|apps?) ${NAME}\\b[^"\\n]*?argocd`, "g"),
  new RegExp(`kubectl[^"\\n]*?argocd[^"\\n]*?\\b(?:get|describe|wait) (?:applications?|apps?) ${NAME}\\b`, "g"),
  new RegExp(`/applications/argocd/${NAME}\\b`, "g"),
];

/** Every app the text names, with its position. */
export function mentions(text: string): Array<{ at: number; app: string }> {
  const out: Array<{ at: number; app: string }> = [];
  for (const re of APP_PATTERNS) for (const m of text.matchAll(re)) out.push({ at: m.index!, app: m[1] });
  return out;
}

/** The last app the text names. */
export function lastMention(text: string): string | null {
  let best: { at: number; app: string } | null = null;
  for (const m of mentions(text)) if (!best || m.at >= best.at) best = m;
  return best?.app ?? null;
}

export type DeployState = "pending" | "failure" | "success" | "none";
export function deployState(d: { sync: string; health: string; operation: string }): DeployState {
  if (d.health === "Degraded" || d.operation === "Failed" || d.operation === "Error" || d.operation === "Terminated")
    return "failure";
  if (d.operation === "Running" || d.health === "Progressing" || d.sync === "Unknown") return "pending";
  if (d.sync === "Synced" && d.health === "Healthy") return "success";
  return "none"; // OutOfSync at rest, Suspended, Missing: not deploying
}

/** The item's colour: yellow while it syncs or rolls out, red degraded, green Synced+Healthy; none when unknown. */
export type Tone = "pending" | "failure" | "success" | null;
export function tone(d: DeployStatus | null): Tone {
  if (!d || d.error) return null;
  const s = deployState(d);
  return s === "none" ? null : s;
}

export const GLYPH: Record<DeployState, string> = { success: "✓", failure: "✗", pending: "◐", none: "·" };

/** `paseo ✓ Synced·Healthy`, `paseo ◐ Synced·Progressing`, `paseo ✗ Synced·Degraded`, `paseo ?` (unreadable). */
export function pillLabel(app: string, d: DeployStatus | null): string {
  if (!d) return app;
  if (d.error) return `${app} ?`;
  return `${app} ${GLYPH[deployState(d)]} ${d.sync}·${d.health}`;
}

interface AppJson {
  status: {
    sync?: { status?: string; revision?: string };
    health?: { status?: string; message?: string };
    operationState?: { phase?: string; message?: string; startedAt?: string; finishedAt?: string };
    resources?: Array<{ kind?: string; name?: string; namespace?: string; status?: string; health?: { status?: string; message?: string } }>;
  };
}

function parseApp(a: AppJson): DeployStatus {
  const op = a.status.operationState;
  const bad = (a.status.resources ?? []).filter(
    (r) => (r.health && r.health.status !== "Healthy") || (r.status && r.status !== "Synced"),
  );
  return {
    sync: a.status.sync?.status ?? "Unknown",
    health: a.status.health?.status ?? "Unknown",
    operation: op?.phase ?? "",
    revision: a.status.sync?.revision ?? "",
    message: a.status.health?.message || op?.message || "",
    startedAt: op?.startedAt ?? null,
    completedAt: op && op.phase !== "Running" ? (op.finishedAt ?? null) : null,
    resources: bad.map((r) => ({
      key: `${r.kind}/${r.namespace ? `${r.namespace}/` : ""}${r.name}`,
      sync: r.status ?? "",
      health: r.health?.status ?? "",
      message: r.health?.message ?? "",
    })),
    error: null,
  };
}

const empty: DeployStatus = {
  sync: "Unknown", health: "Unknown", operation: "", revision: "", message: "",
  startedAt: null, completedAt: null, resources: [], error: null,
};

const TTL_MS = 15_000;
const cache = new Map<string, { at: number; value: Promise<DeployStatus> }>();

/** One read per app every 15 s. Failures come back as `error`, not thrown. */
export function readApp(app: string): Promise<DeployStatus> {
  const hit = cache.get(app);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  for (const [k, v] of cache) if (Date.now() - v.at >= TTL_MS) cache.delete(k);
  const value = run("kubectl", ["get", "application", app, "-n", NS, "-o", "json"], { env, timeout: 20_000 })
    .then(({ stdout }) => parseApp(JSON.parse(stdout) as AppJson))
    .catch((e: Error): DeployStatus => ({ ...empty, error: String(e.message ?? e).slice(0, 300) }));
  cache.set(app, { at: Date.now(), value });
  return value;
}
