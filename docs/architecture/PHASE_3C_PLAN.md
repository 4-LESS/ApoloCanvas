# Fase 3C · Límites entre motor, editor, interfaz y plugin

**Implementada · Validación física pendiente** · 13 de diciembre de 2026 · Base [3B](PHASE_3B.md) en `94f138e`. Ver [pruebas de 3C y regresión de 3B](../releases/TABLET_TESTS.md).

## Decisión y prioridades

Empezar por un cambio pequeño en historial y selección que permita medir si se simplifica el cableado. Después aislar el procesamiento de texto y los comandos del plugin. La separación de los paneles visuales y el ciclo de Live Sync se harán en pasos independientes para poder identificar y revertir regresiones. No hace falta completar toda la lista para preparar la Fase 4.

| Área | Evidencia del grafo local ampliado | Qué medir en cada intervención |
|---|---|---|
| Contratos | DocumentSessionHost 54, FocusSessionHost 53, InkRendererHost 51 e InputControllerHost 39 aristas | Miembros efectivos usados por operación, callbacks eliminados, dependencias nuevas y suscripciones después del cierre. |
| Interfaz | ToolEstuche 97 y Toolbar 73 frente a CanvasController 105 | Si cambiar una herramienta requiere tocar otras, reconstrucciones del DOM y duplicación de listeners. |
| Plugin | ApoloCanvasPlugin 70 | Responsabilidades y recursos que permanecen en onload, onunload y el cambio de nota. |
| Editor | ApoloSpaceExtension agrupa análisis de texto, widgets, decoraciones y sincronización | Importaciones de CodeMirror o del DOM desde el análisis de texto, equivalencia de los documentos resultantes y navegación. |

Los grados se verificaron en el grafo que incluye pruebas y scripts. Sobre `src` el grado de CanvasController es 93. El recuento TypeScript de miembros de los cuatro Host es 37, 47, 38 y 34 en el mismo orden de la tabla. Los valores históricos de centralidad de intermediación (0,045), grado previo del plugin (59) y cohesión (0,05 para la extensión y 0,64 para el keymap) proceden del diagnóstico aportado. Reproducir su método antes de usarlos para comparar revisiones.

## Secuencia de commits

Las casillas registran implementación y verificación automatizada. Las comprobaciones en Obsidian y tablet siguen abiertas en el protocolo físico.

### A · Reducir los callbacks del controlador

| Paso y commit propuesto | Cambio | Criterio de cierre |
|---|---|---|
| [x] 3C.1 · `refactor(phase-3c.1): unify history notifications` | Inventariar los consumidores de [getDocHost](../../src/engine/CanvasController.ts). Empezar con la pareja setToolbarHistory y emitHistoryChanged. Unificar su publicación desde [DocumentSession](../../src/engine/document/DocumentSession.ts). | Un cambio visible por operación, incluido deshacer remoto. Probar dos vistas simultáneas, vista de lectura, ausencia de bus y destrucción. Evitar que una barra reciba el historial de otra nota. |
| [x] 3C.2 · `refactor(phase-3c.2): narrow focus dependencies` | Separar las necesidades de apertura, cámara y cierre de [FocusSession](../../src/engine/focus/FocusSession.ts). Entregar acceso directo a las capacidades de superficie y límites de historial que ya existen. | Probar salida con Escape, cambio de nota, HUD y cierre durante animación. Restaurar cámara, historial, scroll y listeners. |
| [x] 3C.3 · `refactor(phase-3c.3): isolate paint and gesture inputs` | Distinguir la lectura de trazo activo, proyección y selección en [InkRenderer](../../src/engine/render/InkRenderer.ts). Conectar [InputController](../../src/engine/input/InputController.ts) a navegación y desplazamiento de segmentos mediante contratos pequeños. | Probar el pintado y los gestos con dobles mínimos. Mantener sincronía y evitar asignaciones adicionales por muestra. Repetir la carga de trazos y verificar cancelación, palma, pellizco y deshacer. |

Usar [EngineEventBus](../../src/core/events.ts) para notificaciones ya consumadas como cambios de historial o selección, solo si el alcance de la vista queda garantizado. El evento actual de historial carece de identificador de página. Si el bus es compartido, preferir un receptor local o añadir identificación y migrar todos los consumidores en el mismo paso. Cada suscripción conserva y ejecuta su función de baja. Mantener llamadas directas para consultas, comandos ordenados, persistencia, geometría y entrada del lápiz. Rechazar una división que solo agrupe los mismos callbacks bajo otros nombres.

### B · Separar el texto de CodeMirror

| Paso y commit propuesto | Cambio | Criterio de cierre |
|---|---|---|
| [x] 3C.4 · `refactor(phase-3c.4): isolate space markup` | Extraer de [ApoloSpaceExtension](../../src/editor/ApoloSpaceExtension.ts) el escape, normalización, análisis HTML y de bloques, escaneo y mutaciones a un módulo de texto. Migrar consumidores de texto y usar [BoxRegistry](../../src/core/BoxRegistry.ts) directamente. | Ejecutar SpaceBlockLogic y DuplicateSpaceGuardrails. Añadir ejemplos con CRLF, IDs escapados y repetidos, bloques heredados y SVG adyacentes. Importar el módulo sin DOM ni CM6 y comprobar que se conserva el texto ajeno al bloque. |
| [x] 3C.5 · `refactor(phase-3c.5): separate space widgets and decorations` | Separar widget, construcción de decoraciones y sincronización de la vista. Conservar el orden de extensiones, una instancia de cada efecto y campo, la API de creación y el comportamiento del keymap. | Alternar Live Preview, modo fuente y lectura. Verificar navegación vertical, selección, edición protegida, altura, destrucción y ausencia de widgets duplicados. |

### C · Contener la coordinación de main.ts

| Paso y commit propuesto | Cambio | Criterio de cierre |
|---|---|---|
| [x] 3C.6 · `refactor(phase-3c.6): share favorite operations` | Revisar las rutas con y sin controlador de [main.ts](../../src/main.ts). Reutilizar FavoritesStore y ToolController para perfiles y favoritos. | Misma secuencia de altas, renombrado, borrado y ciclos con editor abierto o cerrado. Una sola escritura de ajustes por cambio. |
| [x] 3C.7 · `refactor(phase-3c.7): separate commands and migrations` | Extraer el registro de comandos y la coordinación de migraciones a funciones con dependencias explícitas. Conservar la composición y la descarga en ApoloCanvasPlugin. | Comparar IDs, atajos y disponibilidad de comandos. Ejecutar migraciones dos veces sobre copias de prueba. Verificar cancelación y ausencia de escrituras en el vault real. |

### D · Separar paneles de herramientas

| Paso y commit propuesto | Cambio | Criterio de cierre |
|---|---|---|
| [x] 3C.8 · `refactor(phase-3c.8): extract shape panel` | Empezar por renderShapeContent y los controles de relleno de [ToolEstuche](../../src/ui/ToolEstuche.ts). El estuche conserva apertura, cierre, posición y favoritos. ToolController mantiene las decisiones de estado. | Probar cambio de forma, relleno, edición de selección y favoritos. Reabrir el panel sin duplicar callbacks ni perder el foco. |
| [x] 3C.9 · `refactor(phase-3c.9): separate remaining tool panels` | Separar pluma, resaltador, borrador y lazo. Compartir solo controles con el mismo comportamiento. En [Toolbar](../../src/ui/Toolbar.ts) aislar el arrastre y ajuste de posición de la actualización visual de botones. | Ejecutar FavoritesIntegration, FavoritesProfiles, ToolbarBarrelAndDrawerLifecycle y ToolStateConsistency. Verificar orientación, temas, posición, teclado y botón lateral en tablet. |

### E · Aislar Live Sync y cerrar

| Paso y commit propuesto | Cambio | Criterio de cierre |
|---|---|---|
| [x] 3C.10 · `refactor(phase-3c.10): isolate live sync lifecycle` | Extraer de main.ts la conexión global y el enlace por nota, con propietarios distintos para sus recursos. Conservar el protocolo y la autoridad del escritor. Proteger el cambio rápido de nota frente a enlaces asíncronos tardíos. | Simular A → B → A, fallo de conexión y descarga durante un enlace. Ejecutar LiveSync y el [ensayo entre dos dispositivos](LIVE_SYNC.md). Sin sesiones huérfanas ni tinta de otra nota. |
| [x] 3C.11 · `docs(phase-3c.11): record architecture and validation results` | Repetir auditoría, comparar los dos grafos con sus respectivas bases y registrar resultados y pendientes. | Revisar que el acoplamiento no se haya trasladado a otro módulo. Dos builds idénticos, cero ciclos estáticos de ejecución y resultados físicos identificados por build. |

## Comprobación adicional tras 493dde1

La prueba del coordinador ejecuta LiveSyncSession con un cliente local simulado. Comprueba respuestas tardías A → B → A, desconexión, fallo al unirse y reintento. La migración V2 se repite sobre el vault simulado. Las operaciones de perfil delegan el guardado a ToolController cuando hay una vista activa para evitar una escritura duplicada.

## Rutina por paso

1. Revisar el estado de Git. Añadir o ejecutar la prueba que caracteriza el comportamiento anterior. Guardar la medición inicial del área que cambia.
2. Implementar una sola fila. Ejecutar las pruebas dirigidas, `npm.cmd test`, `npm.cmd run build` y `node scripts/audit-architecture.mjs --graphify`. Cuando se toque entrada, navegación o renderizado, repetir `node scripts/bench-canvas.mjs` bajo condiciones equivalentes.
3. En el mismo commit marcar la fila y registrar fecha, alcance, pruebas, build, métricas comparables y límites. Actualizar el [plan](../planning/IMPLEMENTATION_PLAN.md), el [roadmap](../planning/ROADMAP.md) cuando cambie el estado y el [changelog](../releases/CHANGELOG.md) cuando cambie el comportamiento. Añadir al [protocolo físico](../releases/TABLET_TESTS.md) cualquier comprobación pendiente.
4. Revisar `git diff --cached --check` y la lista de archivos preparados. Incluir los artefactos versionados cuando cambien. Excluir datos personales, conflictos de sincronización y salidas generadas de Graphify. Crear el commit local y comprobar su contenido antes de continuar. Registrar su hash en el siguiente parte de avance.
5. Si una etapa añade dependencias sin simplificar el uso real, revisar el diseño antes de repetirlo. Mantener separados los resultados automáticos y la aceptación manual.

| Paso | Fecha y revisión | Pruebas y build | Cambio medido | Pendiente |
|---|---|---|---|---|
| Base 3B | 2026-12-13 · `94f138e` | 596/596 · `7663c399470c` | 93 en src y 105 en grafo ampliado para CanvasController | Galaxy Tab S10 y ensayo de dos dispositivos |
| 3C.1 | 2026-12-13 · tras e8acd92 | 597 aprobadas · 7d93c11011c1 | Grado CC 93 · 0 ciclos | Prueba física pendiente |
| 3C.2 | 2026-12-13 · tras 74d04cf | 597 aprobadas · 6e83b69e3c03 | Grado CC 93 · 0 ciclos · 663.8 ms | Prueba física pendiente |
| 3C.3 | 2026-12-13 · tras 571dcd6 | 597 aprobadas · 26d82a4ccb4c | Grado CC 93 · 0 ciclos · 658.4 ms | Prueba física pendiente |
| 3C.4 | 2026-12-13 · tras 0c66beb | 598 aprobadas · 55f7e65237e7 | Grado CC 93 · 0 ciclos | Prueba física pendiente |
| 3C.5 | 2026-12-13 · tras 36e9b50 | 598 aprobadas · 7204b7b601dc | Grado CC 93 · 0 ciclos | Prueba física pendiente |
| 3C.6 | 2026-12-13 · tras ddd2cdc | 598 aprobadas · 6a480ec09592 | Grado CC 93 · 0 ciclos | Prueba física pendiente |
| 3C.7 | 2026-12-13 · tras 56b7943 | 598 aprobadas · ef05c3f95b21 | Grado CC 95 · 0 ciclos | Prueba física pendiente |
| 3C.8 | 2026-12-13 · tras 33ec21c | 598 aprobadas · b06f7abf1644 | Grado CC 95 · 0 ciclos | Prueba física pendiente |
| 3C.9 | 2026-12-13 · tras 48f062d | 598 aprobadas · def7fa23b833 | Grado CC 95 · 0 ciclos | Prueba física pendiente |
| 3C.10 | 2026-12-13 · tras cbab58a | 600 aprobadas · b87d8f160818 | Grado CC 98 · 0 ciclos | Prueba física pendiente |
| 3C.11 | 2026-12-13 · tras 71af9cb | 602 aprobadas · 4467404ac803 | Grado CC 93 · 0 ciclos · 655,0 ms | Prueba física pendiente |

## Resultado de 3C

Graphify sobre el repositorio con pruebas y scripts, excluyendo main.js, produjo 3.187 nodos y 9.849 aristas. La tabla cuenta aristas incidentes por símbolo en ese alcance. La última columna mide líneas del archivo o miembros declarados de la interfaz mediante TypeScript.

| Símbolo | Grado 3B | Grado 3C | Tamaño 3B → 3C |
|---|---:|---:|---|
| CanvasController | 105 | 104 | 1.426 → 1.422 líneas |
| ApoloCanvasPlugin | 70 | 36 | 2.264 → 1.519 líneas |
| ToolEstuche | 97 | 71 | 2.528 → 1.521 líneas |
| Toolbar | 73 | 65 | 1.517 → 1.291 líneas |
| DocumentSessionHost | 54 | 53 | 37 → 36 miembros |
| FocusSessionHost | 53 | 49 | 47 → 45 miembros |
| InkRendererHost | 51 | 49 | 38 → 37 miembros |
| InputControllerHost | 39 | 34 | 34 → 30 miembros |

El grafo limitado a src tiene 2.589 nodos y 8.291 aristas. CanvasController vuelve a 93, igual que en 3B, después de acotar los tipos consumidos por comandos, migraciones y Live Sync. La auditoría TypeScript detectó cero ciclos estáticos de ejecución. Excluye tipos borrados e importaciones dinámicas. Graphify omite cuatro archivos de reexportación. No se recalcularon la intermediación ni la cohesión históricas.

Los cuatro contratos suman 148 miembros frente a 156. Hay interfaces nuevas por función, por lo que esa diferencia mide solo esos cuatro contratos. Conviene revisar primero FocusSessionHost cuando cambie el ciclo de Focus. En el grafo ampliado ShapePanel tiene 26 aristas, FavoriteOperations 23, LiveSyncCoordinator 16 y ToolbarPositioning 13.

- **Motor** · Historial local por vista, dependencias de Focus y entradas de navegación y predicción en `74d04cf`, `571dcd6` y `0c66beb`.
- **Editor** · `36e9b50` y `ddd2cdc` reducen ApoloSpaceExtension de 1.011 a 61 líneas. SpaceMarkup procesa texto sin DOM ni CodeMirror. Widgets, decoraciones, navegación y sincronización quedan separados.
- **Plugin** · `56b7943` y `33ec21c` separan favoritos, comandos y migraciones. Se conservaron los 28 identificadores de comandos y se probó repetir la migración V2 en un vault simulado.
- **Interfaz** · `48f062d` y `cbab58a` separan formas, lazo, borrador y posicionamiento. Pluma y resaltador comparten StrokePanels porque reutilizan controles.
- **Live Sync** · `493dde1` y `71af9cb` aíslan el ciclo de conexión, descartan respuestas obsoletas y evitan guardar perfiles redundantes. El transporte simulado cubre A → B → A, cierre durante el enlace y reintento.

La build 0.3.0 · 3.7.0 · `4467404ac803` pasó la compilación y 602 pruebas en 107 suites. Dos compilaciones dieron SHA-256 idénticos por archivo para main.js, styles.css y manifest.json. La mediana local de bench-canvas fue de 655,0 ms en siete ejecuciones con 200 trazos y 50 movimientos. Falta medir la interacción táctil y verificar sincronización real entre dispositivos.
