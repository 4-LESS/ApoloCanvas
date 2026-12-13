# Plan de Fase 3 · Arquitectura y refactorización incremental

Objetivo: reducir `CanvasController.ts` (~8.166 líneas / 252 métodos) a un coordinador delgado y modularizar `styles.css` (~6.031 líneas), manteniendo 0 regresiones, 0 dependencias circulares y compilación determinista.

## Regla de dependencia
`Input → Session/Document → Camera & EditorAdapter → InkRenderer (solo lectura) → Persistence / LiveSync (bordes)`

Ningún módulo nuevo recibe `CanvasController` completo como dependencia.

## Hitos
1. **3.1 · CameraController** (`src/engine/camera/CameraController.ts`): zoom, límites, scroll focal, fling/inercia y proyección pantalla ↔ documento.
2. **3.2 · FocusSession** (`src/engine/focus/FocusSession.ts`): ciclo de vida de Focus, bookmarks, cámara Focus, reutilización de fondo y listeners.
3. **3.3 · InputController** (`src/engine/input/InputController.ts`): clasificación lápiz/palma/dedos, gestos, barrel S-Pen, hold-to-snap y captura de punteros.
4. **3.4 · InkRenderer** (`src/engine/render/InkRenderer.ts`): capas canvas, DPR, `BoundedStrokeCache`, horneado, pintado de elementos, freeze/restore y pintado incremental remoto.
5. **3.5 · DocumentSession** (`src/engine/document/DocumentSession.ts`): mutaciones de `PageDocument`, borrado, selección/lazo, conectores, `HistoryManager`, `SpatialGrid`, persistencia y `LiveSyncSession`.
6. **3.6 · EditorAdapter** (`src/engine/editor/EditorAdapter.ts`): anclajes CodeMirror, `blockPositionCache`, re-anclaje, bloques `apolo-space`, `ResizeObserver`/`MutationObserver`.
7. **3.7 · Estilos por componente** (`src/styles/*.css`): división modular de `styles.css` con ensamblado determinista en `esbuild.config.mjs`.

## Segunda pasada

La [Fase 3B](PHASE_3B.md) completa la separación de responsabilidades. El informe detalla la propiedad del estado, los contratos, la auditoría final y las pruebas pendientes.
