# orca-estado

Plugin de [Orca](https://github.com/stablyai/orca) que pone en la **status bar** los tres estados que los plugins de
Paseo daban como píldoras del composer (`paseo-argocd`, `paseo-ci`, `paseo-descuento`), para el workspace enfocado:

| Item | Qué muestra | De dónde sale |
|---|---|---|
| `argocd` | `paseo ✓ Synced·Healthy` — la app ArgoCD que el agente despliega | `kubectl get application -n argocd` (kubeconfig local), 15 s TTL |
| `ci` | `#1821 ◐ 3/7` — la CI del PR en el que trabaja (GitHub o Bitbucket) | `gh pr view` / API de Bitbucket, 15 s TTL |
| `descuento` | `−40 % · quedan 3 h 12 m` — ventana nocturna de Alibaba (22:00–08:00 UTC+8) | reloj; solo con agente lanzado con `--model alibaba/…` |

La status bar de Orca es global, no por agente: los items reflejan el **workspace enfocado**
(`workspace.readContext` + evento `workspace.changed`). La referencia al PR y a la app se captura con el hook
`agent.tool.before` sobre los comandos shell del agente — las mismas regex de captura que los plugins de Paseo
(fuerte/mención, última ganadora) — y el modelo con `agent.launch.before`. Sin polling nuevo: relecturas con el TTL
de 15 s de los plugins de referencia y repinte cada 30 s (la cuenta atrás).

## Requisitos en la máquina donde corre Orca

- `kubectl` con `KUBECONFIG` (o `~/.kube/config`) que alcance el clúster — para el item de ArgoCD.
- `gh` con sesión (`gh auth status`) — para la CI de GitHub; `BITBUCKET_TOKEN` (o `BITBUCKET_USERNAME` +
  `BITBUCKET_APP_PASSWORD`) para Bitbucket.
- Sin ellas el item correspondiente se queda oculto o muestra `?`; el resto sigue funcionando.

## Desarrollo

```sh
npm ci && npm run typecheck && npm test   # CI también
/Applications/Orca.app/Contents/Resources/bin/orca plugin validate .
/Applications/Orca.app/Contents/Resources/bin/orca plugin dev load .   # pide aprobación la primera vez
```

Orca vigila la carpeta de desarrollo y recarga al guardar. Logs: `orca plugin logs local.estado`.
