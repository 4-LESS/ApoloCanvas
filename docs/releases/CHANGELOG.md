# Registro de cambios · Apolo Canvas

## Sin publicar · Separación de Apolo Live Sync

Canvas 0.3.0 · 23598cb77318 funciona con guardado local. Para colaboración instalar también Apolo Live Sync 0.1.0 · 4ac661b6c6be en ambos equipos. Los paneles comparten el modelo y el historial de cada nota. El journal conserva los ajustes de cajas vacías. La tinta espera una sala confirmada para enviarse. Ver [resultados](../architecture/SYNC_SPLIT.md) y [pruebas físicas pendientes](TABLET_TESTS.md).

## Sin publicar · Fase 3D

- **0.3.0 · Build `577f7ad08131` (reproducible · Fase 3D completa 3D.1–3D.13 + multi-vista)**.
  - **Bloque A (3D.1–3D.3)**: Aislamiento por documento de `BoxRegistry` mediante `BoxRegistryManager` con conteo de referencias, soporte de renombrado y cero colecciones estáticas mutables.
  - **Bloque B (3D.4–3D.5)**: Pruebas de referencia SVG (`tests/SvgSerialization.test.ts`) y extracción del serializador, parser, caché de trazos instanciable (`StrokeSvgCache` con huella de geometría completa) y adaptador DOM de vista previa a `src/io/svg/`.
  - **Bloque C (3D.6–3D.7)**: Extracción de `ApoloCanvasSettingsTab` y `SettingsHost` (11 miembros) a `src/ui/settings/` y separación por dominio de `src/core/types/{boxes,tools,favorites,ink,defaults}.ts`.
  - **Estabilización (3D.8–3D.13)**: Leases contabilizados en CM6 (`ApoloSpaceSyncController`) y modo lectura (`MarkdownRenderChild`) con rehidratación desde caché; separación de `boxRenderMetadata` respecto a `document.boxes` en `PersistenceQueue.stage()` (preserva trazos huérfanos heredados, mantiene protección de conflictos en cajas reales y conserva estilos de cajas vacías); huella completa de puntos/presión en `computeBoxPreviewSvgHash()`.
  - **Multi-vista simultáneo**: `Map<WorkspaceLeaf, ManagedLeafController>` en `main.ts` + `setActiveSurface()` en `CanvasController`/`CanvasUI` para mostrar tinta en múltiples notas Markdown a la vez y mantenerla visible al enfocar un PDF o ventana externa sin duplicar la barra flotante.
- 626 pruebas aprobadas, 0 ciclos estáticos de ejecución y build reproducible verificada con SHA-256. Pendientes las [pruebas en tablet y entre dispositivos](TABLET_TESTS.md).

## Sin publicar · Fase 3C

- **0.3.0 · Build `4467404ac803`**. [Fase 3C](../architecture/PHASE_3C_PLAN.md) con historial por vista, contratos del motor acotados y módulos separados para espacios, paneles, favoritos, comandos, migraciones y conexión de Live Sync.
- Se descartan respuestas tardías al cambiar de nota y se evitan guardados redundantes del perfil. Se conservaron los 28 identificadores de comandos.
- 602 pruebas aprobadas. Pendientes las [pruebas en tablet y entre dispositivos](TABLET_TESTS.md).

## Sin publicar · Fase 3B

- **0.3.0 · Build `7663c399470c`**. [Fase 3B](../architecture/PHASE_3B.md) con sesiones separadas de dibujo, herramientas, interfaz, cajas, navegación y manipulación de formas. DocumentSession aplica las mutaciones y EditorAdapter procesa la cola Markdown.
- Corregidos el historial al deslizar segmentos con el dedo, la conservación del ajuste de cuadrícula desde la barra y la cancelación de temporizadores al cerrar. Eliminados dos ciclos de importación del registro de formas.
- 596 pruebas aprobadas. Pendientes las [pruebas de Galaxy Tab S10](TABLET_TESTS.md).

## Sin publicar · Fase 3 (Arquitectura)
- **0.3.0 (build `393c77dc2929`)**:
  - **3.1 `CameraController` (`5cb6033`)**: extracción completa del controlador de cámara (`612` líneas) desde `CanvasController` (`7,686` líneas), con 8 pruebas unitarias en `tests/CameraController.test.ts` (`562` pruebas en total pasando).
  - **3.7 CSS modular (`1ea29c2`)**: modularización de `styles.css` en 8 módulos bajo `src/styles/*.css` validados con `esbuild` (`tests/StylesBuild.test.ts`).
  - **3.2 `FocusSession` (`79b71c4`)**: extracción completa del ciclo de vida Focus, cámara Focus, congelado/restauración de fondo, tecla `Escape`, bookmarks y contabilidad de memoria (`446` líneas) desde `CanvasController` (`7,534` líneas), con 6 pruebas unitarias en `tests/FocusSession.test.ts` (`567` pruebas en total pasando, build `270223df3477`).
  - **3.3 `InputController` (`f955021`)**: extracción completa de gestos táctiles (1 dedo, rechazo de palma, deslizado de segmentos, 2 dedos) y hold-to-snap (`472` líneas) desde `CanvasController` (`7,319` líneas), con 8 pruebas unitarias en `tests/InputController.test.ts` (`573` pruebas en total pasando, build `d271aced5575`).
  - **3.4 `InkRenderer` (`0544f73`)**: extracción completa del pipeline de renderizado (`paint`, `paintInner`, `paintElement`, `paintActive`, `paintRemoteElementIncremental`, `paintSnapPreview`, `paintSnapTargets`, `resizeCanvases`, `positionLayer` y caché de sprites) (`1,129` líneas) desde `CanvasController` (`6,876` líneas), con 6 pruebas unitarias en `tests/InkRenderer.test.ts` (`578` pruebas en total pasando, build `3c0eabb078c1`).
  - **3.5 `DocumentSession` (`91e6765`)**: extracción completa de mutaciones de `PageDocument`, borrado, selección/lazo, conectores, `HistoryManager`, `SpatialGrid`, metadatos/persistencia y `LiveSyncSession` (`891` líneas) desde `CanvasController` (`6,320` líneas), con 6 pruebas unitarias en `tests/DocumentSession.test.ts` (`583` pruebas en total pasando, build `a3e01d9970c1`; Graphify `DocumentSession` grado `11` → `55`).
  - **3.6 `EditorAdapter` (`a908a87`)**: extracción completa de geometría de contenido, resolución de anclajes CodeMirror/Reading mode, `reanchor`, `reanchorPreview`, `syncPreviewSpacing`, `computeMinLineBelowFreehandInk` y guardas de `focusEditorAt` (`733` líneas) desde `CanvasController` (`5,775` líneas), con 5 pruebas unitarias en `tests/EditorAdapter.test.ts` (`587` pruebas en total pasando, build `e550ab4469e2`; Graphify `EditorAdapter` grado `25`).

## 0.2.2 · Desarrollo local · Hitos 2.3.2–2.3.5 + Live Sync Tailscale
- **Rendimiento (2.3.2–2.3.5)**:
  - Índice espacial incremental al finalizar trazos simples (`SpatialGrid`), evitando reconstrucciones completas de 8.000 trazos.
  - Persistencia incremental de SVGs por caja (`cachedBoxInputStamp` en `PersistenceQueue`), evitando regenerar cajas intactas.
  - Caché gráfica acotada LRU (`BoundedStrokeCache`, 64 MiB) con liberación inmediata de bitmaps.
  - Reutilización del fondo congelado de Focus al salir cuando coinciden revisión, geometría, scroll, zoom y tema.
  - Historial incremental (`HistoryManager`) con entradas O(1) para trazos simples y fallback de instantáneas.
- **Live Sync sobre Tailscale (Experimental)**:
  - Hub WebSocket independiente (`scripts/live-sync-hub.mjs`) con conexión global permanente y cambio instantáneo de sala por nota.
  - Emparejamiento en 1 paso (`obsidian://apolo-live-sync`), tinta en vivo con ventana de gracia, pintado incremental remoto, CRDT Markdown en tiempo real (`Yjs` + CodeMirror 6) y Single-Writer Lease.

## 0.2.1 · Desarrollo local · Hito 2.3.1

- Identificación de la build en el manifiesto, el informe y el comando de verificación.
- Tiempos de interacción, dibujo, Focus y persistencia, desglose de memoria y detección de tareas largas cuando el entorno lo admite.

## Sin publicar · Madurez 2.1 y 2.2

- HUD ampliado, informe copiable y [tres escenas de prueba](TABLET_TESTS.md).

## Sin publicar · Madurez 1

- Guardado por nota, reintentos y recuperación local con copia ante conflictos.
- Correcciones de anclaje al editar con zoom, nitidez en alta densidad e historial tras recuperar tinta.

## [0.2.0](https://github.com/4-LESS/ApoloCanvas/tree/v0.2.0) · 12 de diciembre de 2026

[PR #10](https://github.com/4-LESS/ApoloCanvas/pull/10) · [Cambios desde la base anterior](https://github.com/4-LESS/ApoloCanvas/compare/3e8e0ca...v0.2.0)

La actualización conserva el formato de notas V2 y el requisito de Obsidian 1.5.0. Tras actualizar los tres archivos, recargar Obsidian para que la sesión adopte los controles nuevos.

### Escritura y navegación

- Zoom y desplazamiento suaves con correcciones del gesto de pellizco (`c04c36b`).
- Focus con papel dedicado, edición limitada a la caja activa y conservación del documento completo. La misma barra se desplaza al borde equivalente y vuelve a la nota (`7177bee`, `5f1d19b`, `9bd523f`).
- Apertura inicial al 90 %, cámara recordada por caja, navegación entre 50 % y 400 % y crecimiento preventivo del papel. La reserva visual por sí sola no agranda la caja guardada (`87b32ac`, `bbf98fd`).
- Transiciones interrumpibles al apoyar el lápiz. El editor se pinta antes del fundido de salida para evitar un intervalo sin tinta (`bf93809`, `bbf98fd`).

### Controles y mantenimiento

- Entrada y salida en la esquina izquierda, menú de página a la derecha. Retirados la opción redundante de pantalla completa y el tirador lateral. Se conserva el ajuste vertical (`71cc82b`, `b6ff53e`).
- Eliminados la cámara antigua sin uso y estilos heredados. Se excluyeron del repositorio los archivos locales de herramientas (`a942475`).
- Plan de implementación revisado y documentación de instalación, arquitectura, recuperación y validación consolidada en la fase 5.2.

La limpieza 5.1 pasó 487 pruebas locales. La [fase 5.3](VALIDATION.md) corrigió la versión raíz del lockfile en 4d41b86, incorporó una prueba de metadatos y verificó 488 pruebas, compilación limpia y navegación en Galaxy Tab.

## Base integrada en main · 3e8e0ca

- Motores de lápices, perfiles, favoritos y herramientas de formas (`89fcce8`, `427f643`, `61ad0dd`).
- Persistencia de notas y recursos asociados, exportación portátil y lectura de formatos anteriores (`8761722`).
- Mejoras de sincronización y recarga de tinta en el editor sin depender de Shizuku (`3e8e0ca`).
