// Lo no trivial del port: las regex de captura (PR/app) y la ventana de descuento. Las mismas entradas que validan
// los tests de paseo-ci y paseo-descuento, más la ventana sobre instantes fijos.
import assert from "node:assert/strict";
import test from "node:test";

import { deployState, lastMention, pillLabel } from "../worker/argocd.ts";
import { lastPrRef, overall } from "../worker/ci.ts";
import { modelFromCommand } from "../worker/main.ts";
import { isAlibaba, nightPct, nightWindow, pildoraLabel } from "../worker/ventana.ts";

test("captura la PR fuerte de un gh pr checks", () => {
  const f = lastPrRef('gh pr checks 1821 -R pocharlies-org/dgx-infra');
  assert.ok(f);
  assert.equal(f.strong, true);
  assert.deepEqual(f.ref, { forge: "github", repo: "pocharlies-org/dgx-infra", number: 1821 });
});

test("la URL de gh pr create es fuerte; una mención suelta no", () => {
  const strong = lastPrRef('gh pr create --title x && echo https://github.com/acme/app/pull/7');
  assert.equal(strong?.strong, true);
  assert.equal(strong?.ref.number, 7);
  const mention = lastPrRef("mira pocharlies-org/k8s-infra#42 que está fusionado");
  assert.equal(mention?.strong, false);
  assert.equal(mention?.ref.number, 42);
});

test("captura la app de argocd del comando", () => {
  assert.equal(lastMention("argocd app sync paseo --prune"), "paseo");
  assert.equal(lastMention("kubectl get application qwen38-lab -n argocd"), "qwen38-lab");
  assert.equal(lastMention("kubectl -n argocd wait application garagepi --for=condition=Healthy"), "garagepi");
  assert.equal(lastMention("kubectl get pods -n llm"), null);
});

test("deployState y el rótulo", () => {
  assert.equal(deployState({ sync: "Synced", health: "Progressing", operation: "" }), "pending");
  assert.equal(deployState({ sync: "Synced", health: "Degraded", operation: "Succeeded" }), "failure");
  const d = { sync: "Synced", health: "Healthy", operation: "Succeeded", revision: "", message: "", startedAt: null, completedAt: null, resources: [], error: null };
  assert.equal(pillLabel("paseo", d), "paseo ✓ Synced·Healthy");
});

test("overall: un fallo manda, sin checks none", () => {
  assert.equal(overall([{ state: "failure" }, { state: "pending" }]), "failure");
  assert.equal(overall([{ state: "success" }, { state: "pending" }]), "pending");
  assert.equal(overall([]), "none");
});

test("el modelo del comando de arranque, con o sin comillas", () => {
  assert.equal(modelFromCommand("claude '--dangerously-skip-permissions' '--model' 'alibaba-q38-flash' -- hola"), "alibaba-q38-flash");
  assert.equal(modelFromCommand("claude --model alibaba/qwen3-max"), "alibaba/qwen3-max");
  assert.equal(modelFromCommand("claude"), null);
});

test("la ventana nocturna lee UTC+8", () => {
  assert.equal(nightWindow(Date.UTC(2026, 10, 30, 15, 0)).active, true); // 23:00 UTC+8
  assert.equal(nightWindow(Date.UTC(2026, 10, 30, 1, 0)).active, false); // 09:00 UTC+8
  assert.equal(nightWindow(Date.UTC(2026, 10, 30, 23, 30)).active, true); // 07:30 UTC+8
});

test("porcentajes y disparo de Alibaba", () => {
  assert.equal(nightPct("alibaba/qwen3-max"), 40);
  assert.equal(nightPct("alibaba/deepseek-v3.2"), 50);
  assert.equal(nightPct("alibaba/otro"), null);
  assert.equal(isAlibaba("alibaba/qwen3-max"), true);
  assert.equal(isAlibaba("claude-opus-5-5"), false);
  assert.equal(isAlibaba(null), false);
});

test("el rótulo del descuento dice cuánto queda", () => {
  const dentro = pildoraLabel("alibaba/qwen3-max", Date.UTC(2026, 10, 30, 15, 0));
  assert.match(dentro, /^−40 % · quedan \d/);
});
