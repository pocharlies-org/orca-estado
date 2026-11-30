// El worker de la status bar: los tres items reflejan el workspace enfocado. La referencia al PR y a la app de ArgoCD
// la captura agent.tool.before (los comandos shell del agente, como escaneaba el timeline paseo-ci/paseo-argocd) y el
// modelo lo captura agent.launch.before (`--model …`). Los relecturas llevan el mismo TTL (15 s) y el mismo tick
// (30 s) que las píldoras de Paseo: no hay polling nuevo.
import { lastMention, pillLabel as argoLabel, readApp, tone as argoTone } from "./argocd.ts";
import { lastPrRef, pillLabel as ciLabel, readCi, tone as ciTone, type PrRef } from "./ci.ts";
import { isAlibaba, nightWindow, pildoraLabel, pildoraLineas } from "./ventana.ts";

type Orca = {
  host: { call(method: string, params?: unknown): Promise<unknown> };
  events: { on(event: string, handler: (payload: any) => void): { dispose(): void } };
  hooks: { on(event: string, handler: (payload: any, next: (event?: any) => unknown) => unknown): { dispose(): void } };
  log(message: string): void;
};

type Refs = { pr?: PrRef; prStrong?: boolean; app?: string; model?: string };

const TICK_MS = 30_000; // la cadencia de repinte de las píldoras de Paseo (la cuenta atrás); las lecturas, a 15 s
const TONE = { pending: "warning", failure: "danger", success: "success", none: "neutral" } as const;

let focus: string | null = null;
const refs = new Map<string, Refs>();
const rendered = new Map<string, string>();
let orca: Orca | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let running = false;
let pending = false;

async function set(id: string, fields: Record<string, unknown>): Promise<void> {
  if (!orca) return;
  const sig = JSON.stringify(fields);
  if (rendered.get(id) === sig) return;
  rendered.set(id, sig);
  try {
    await orca.host.call("statusBar.update", { id, ...fields });
  } catch (e) {
    rendered.delete(id);
    orca.log(`statusBar.update ${id}: ${String(e)}`);
  }
}

function schedule(): void {
  if (running) {
    pending = true;
    return;
  }
  running = true;
  void render().finally(() => {
    running = false;
    if (pending) {
      pending = false;
      schedule();
    }
  });
}

async function render(): Promise<void> {
  const r = focus ? refs.get(focus) : undefined;

  if (r?.app) {
    const d = await readApp(r.app);
    const t = argoTone(d);
    const lines = [`${r.app}: sync ${d.sync} · health ${d.health}`];
    if (d.message) lines.push(d.message);
    for (const res of d.resources.slice(0, 4)) lines.push(`${res.key} ${res.sync}·${res.health}`);
    if (d.error) lines.push(d.error);
    await set("argocd", { visible: true, text: argoLabel(r.app, d), tone: TONE[t ?? "none"], tooltip: lines.join(" — ") });
  } else {
    await set("argocd", { visible: false });
  }

  if (r?.pr) {
    const ci = await readCi(r.pr);
    const t = ciTone(ci);
    const lines = [`${ci.title} · ${ci.checks.filter((c) => c.state !== "pending").length}/${ci.checks.length}`];
    for (const c of ci.checks.filter((c) => c.state === "failure").slice(0, 4)) lines.push(`${c.name}: ${c.detail}`);
    if (ci.error) lines.push(ci.error);
    await set("ci", { visible: true, text: ciLabel(r.pr, ci), tone: TONE[t ?? "none"], tooltip: lines.join(" — ") });
  } else {
    await set("ci", { visible: false });
  }

  if (r?.model && isAlibaba(r.model)) {
    const active = nightWindow(Date.now()).active;
    await set("descuento", {
      visible: true,
      text: pildoraLabel(r.model, Date.now()),
      tone: active ? "success" : "neutral",
      tooltip: pildoraLineas(r.model, Date.now()).join(" — "),
    });
  } else {
    await set("descuento", { visible: false });
  }
}

export default async function activate(api: Orca): Promise<void> {
  orca = api;
  const ctx = (await orca.host.call("workspace.readContext")) as { workspaceId?: string } | null;
  focus = ctx?.workspaceId ?? null;

  orca.events.on("workspace.changed", (p: { context?: { workspaceId?: string } | null }) => {
    focus = p?.context?.workspaceId ?? null;
    schedule();
  });

  orca.hooks.on("agent.tool.before", (e: { workspaceId?: string | null; input?: { command?: string; cmd?: string } }, next) => {
    const ws = e?.workspaceId;
    const command = e?.input?.command ?? e?.input?.cmd;
    if (ws && command) {
      const r = refs.get(ws) ?? {};
      let changed = false;
      const found = lastPrRef(command);
      if (found && (!r.pr || found.strong || !r.prStrong)) {
        r.pr = found.ref;
        r.prStrong = found.strong;
        changed = true;
      }
      const app = lastMention(command);
      if (app && app !== r.app) {
        r.app = app;
        changed = true;
      }
      if (changed) {
        refs.set(ws, r);
        if (ws === focus) schedule();
      }
    }
    return next(e);
  });

  orca.hooks.on("agent.launch.before", (e: { workspaceId?: string | null; command?: string }, next) => {
    const m = /(?:^|\s)--model[= ]([^\s"]+)/.exec(String(e?.command ?? ""));
    if (m && e?.workspaceId) {
      const r = refs.get(e.workspaceId) ?? {};
      if (r.model !== m[1]) {
        r.model = m[1];
        refs.set(e.workspaceId, r);
        if (e.workspaceId === focus) schedule();
      }
    }
    return next(e);
  });

  timer = setInterval(schedule, TICK_MS);
  schedule();
}

export function deactivate(): void {
  if (timer) clearInterval(timer);
  timer = null;
  orca = null;
}
