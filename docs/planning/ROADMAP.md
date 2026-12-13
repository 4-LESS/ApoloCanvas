# Roadmap · Apolo Canvas

Corte del 13 de diciembre de 2026. El [plan de implementación](IMPLEMENTATION_PLAN.md) detalla las tareas y criterios de aceptación. El [registro de cambios](../releases/CHANGELOG.md) recoge lo entregado.

## Cierre de la integración de zoom y Focus

| Hito | Estado | Evidencia o siguiente acción |
|---|---|---|
| 4 · Zoom y Focus | Cerrado funcionalmente | [Comportamiento y comprobaciones](../architecture/PLAN_FOCUS.md) |
| 5.1 · Limpieza | Completado | `a942475`, 487 pruebas y build local |
| 5.2 · Documentación | Completado | [Uso y recuperación](../../README.md), [arquitectura](../architecture/ARCHITECTURE.md), cambios y planes consolidados |
| 5.3 · Validación | Completado | [Informe de validación](../releases/VALIDATION.md) · 488 pruebas, compilación reproducible y comprobación de Focus en tablet. |
| 5.4 · Git | Completado | [PR #10](https://github.com/4-LESS/ApoloCanvas/pull/10) de feat/zoom-pan en main y etiqueta [v0.2.0](https://github.com/4-LESS/ApoloCanvas/tree/v0.2.0). |

## Madurez hacia 1.0

| Fase | Situación actual | Condición para avanzar |
|---|---|---|
| 1 · Integridad | Cerrada en `main` (`4d6211f`). | Mantener las pruebas de recuperación, sincronización y edición entre vistas. |
| 2.1–2.2 · Diagnóstico | Cerradas. HUD y tres escenas implementados. | — |
| 2.3 · Rendimiento (2.3.1–2.3.5) | **Cerrado en código**: índice espacial incremental, SVG selectivos, caché LRU de 64 MiB, reutilización de fondo en Focus e historial incremental (`HistoryManager`). | **2.3.6**: repetir las 3 escenas en Galaxy Tab S10 para comparar antes/después. |
| 2.4 · Interacciones | En validación manual por el usuario en paralelo. | Afinar palma, gestos, teclado, rotación, menús y barra. |
| 2.5 · Uso diario | En validación manual por el usuario en paralelo. | Clase de dos horas, suspensión, reanudación y sincronización tablet → PC → tablet. |
| **3 · Arquitectura** | **Completada** (`refactor/phase-3-architecture`). Cerradas `3.1 CameraController` (`5cb6033`), `3.2 FocusSession` (`79b71c4`), `3.3 InputController` (`f955021`), `3.4 InkRenderer` (`0544f73`), `3.5 DocumentSession` (`91e6765`), `3.6 EditorAdapter` (`a908a87`) y `3.7 CSS modular` (`1ea29c2`). `CanvasController`: ~`8,166` → `5,775` líneas. Plan en [PHASE_3_PLAN.md](../architecture/PHASE_3_PLAN.md). | Dos ciclos previos en formas, corregidos en 3B. `587/587` pruebas pasando y build determinista `e550ab4469e2`. |
| **3B · Consolidación** | [Fase 3B](../architecture/PHASE_3B.md) implementada. CanvasController queda en 1.426 líneas y 51 métodos. Grado Graphify sobre src de 350 a 93. | 596 pruebas aprobadas, cero ciclos estáticos de ejecución y build reproducible `7663c399470c`. |
| **3C · Deuda técnica** | [Implementada hasta 3C.11](../architecture/PHASE_3C_PLAN.md). 602 pruebas aprobadas y build reproducible `4467404ac803`. | Validar en tablet y comprobar Live Sync entre dispositivos. |
| **3D · Aislamiento y SVG** | **Completada y estabilizada (3D.1–3D.13 + multi-vista)** en [PHASE_3D_PLAN.md](../architecture/PHASE_3D_PLAN.md). `BoxRegistry` aislado por documento con leases por vista (0 estáticos mutables), `boxRenderMetadata` separado de `document.boxes`, soporte multi-vista simultáneo (varias notas + PDF), serializador SVG en `src/io/svg/`, ajustes en `src/ui/settings/` y tipos por dominio en `src/core/types/`. | 626 pruebas aprobadas, 0 ciclos estáticos y build reproducible `577f7ad08131`. Validar en tablet junto con 3C. |
| 4 · Versión estable | Documentación inicial y scripts locales disponibles. | Automatizar validación, comprobar restauración y cumplir los criterios de 1.0. |

**Próximo paso.** Completar las [pruebas en tablet](../releases/TABLET_TESTS.md) de 3D, 3C, 3B, 2.3.6, 2.4 y 2.5 antes de abrir la Fase 4.

## Experimento Live Sync sobre Tailscale

- **Estado**: prototipo funcional (Etapas 1 y 2 + Bloque A + Bloque B) en `feat/live-sync-tailscale` (`307d1df`), validado en vivo entre PC Windows y Galaxy Tab S10+ sobre `wss://aless.taild96df4.ts.net/apolo-sync`.
- **Incluye**: Hub Node independiente, conexión global permanente con cambio instantáneo de sala, emparejamiento en 1 paso (`obsidian://apolo-live-sync`), tinta en vivo sin parpadeos, pintado incremental en `dryCanvas`, CRDT Markdown en vivo (`Yjs` + CodeMirror 6) y Single-Writer Lease para evitar conflictos `.sync-conflict` de Syncthing.
