# Fase 3B · Consolidación de CanvasController

13 de diciembre de 2026 · v0.3.0 · Hito 3.7.0 · Build `7663c399470c`

La implementación y las comprobaciones de escritorio están completas. Quedan los [recorridos de Galaxy Tab S10](../releases/TABLET_TESTS.md) y el ensayo de dos dispositivos. El punto de comparación es `007d569`, cierre de 3.6.

## Dónde hacer cada cambio

| Hito | Responsable | Límite de la operación |
|---|---|---|
| 3B.1 | [Caracterización de la vista](../../tests/CanvasLifecycle.test.ts) | Un gesto completo conserva su identidad al deshacer y rehacer. La vista libera temporizadores al cerrar. |
| 3B.2 | [DocumentSession](../../src/engine/document/DocumentSession.ts) | Inserción de tinta y formas, metadatos, selección, geometría, anclajes, historial e índice. La tinta emite el final antes del alta remota. Una forma pertenece al historial del gesto que la originó. |
| 3B.3 | [Registro de formas](../../src/engine/shapes/registry.ts) | Los algoritmos de elementos y conectores consultan directamente el registro. El índice conserva las exportaciones públicas. |
| 3B.4 | [ToolController](../../src/engine/tools/ToolController.ts) | Selección de herramienta, perfiles, favoritos, estilo y cuadrícula. Barra y estuche usan el mismo cambio de estado. |
| 3B.5 | [CanvasUI](../../src/engine/ui/CanvasUI.ts) | Montaje, menús, cursor, actualización visual y desmontaje. |
| 3B.6 | [BoxController](../../src/engine/boxes/BoxController.ts) y [EditorAdapter](../../src/engine/editor/EditorAdapter.ts) | Las cajas coordinan interacción y DOM. El adaptador aplica la cola Markdown, intenta la transacción CodeMirror y conserva la alternativa mediante el vault. El cálculo de anclajes se entrega a la sesión del documento. |
| 3B.7 | [DrawingSession](../../src/engine/input/DrawingSession.ts) | Inicio, muestras, predicción, reconocimiento, finalización y cancelación. La proyección se lee una vez por lote de muestras agrupadas. |
| 3B.8 | [ShapeInteraction](../../src/engine/shapes/ShapeInteraction.ts) | Controles, guías, conectores y desplazamiento de segmentos. El historial táctil recibe la captura anterior al desplazamiento. |
| 3B.9 | [CanvasController](../../src/engine/CanvasController.ts) y [CanvasNavigation](../../src/engine/camera/CanvasNavigation.ts) | La vista conecta servicios, eventos, geometría y ciclo de vida. La navegación coordina rueda, gestos, inercia y cámara local de Focus. |
| 3B.10 | [Auditoría](../../scripts/audit-architecture.mjs) y [carga sintética](../../scripts/bench-canvas.mjs) | Verificación automática local y protocolo manual separado. |

El plugin y ApnoteWorkspace acceden ahora a los comandos internos mediante `controller.tools`, `controller.boxes` y `controller.drawing`. Los consumidores externos que llamen directamente a los antiguos métodos de clase tendrían que migrarlos. Se conserva el formato V2. Las referencias entre servicios se tipan por las capacidades usadas. Los constructores almacenan las dependencias y la inicialización de herramientas empieza una vez construido el conjunto. Hay referencias bidireccionales entre objetos y entre tipos.

## Resultados comparables

| CanvasController | 3.6 | 3B |
|---|---:|---:|
| Líneas | 5.775 | 1.426 |
| Métodos TypeScript | 245 | 51 |
| Propiedades | 132 | 49 |
| Accesores | 60 | 8 |
| Delegaciones simples a los seis módulos originales | 83 | 5 |
| Importaciones locales | 42 | 25 |
| Grado Graphify sobre src | 350 | 93 |
| Ciclos estáticos de ejecución en src | 2 | 0 |

La extracción limpia sobre `src` produjo 2.490 nodos y 8.047 aristas. El grado cuenta aristas incidentes al nodo de la clase. De las 93, 68 son relaciones de método. Los grados de ToolController y DocumentSession son 80 cada uno, DrawingSession 44, CanvasUI y BoxController 41 cada uno, CanvasNavigation 22 y ShapeInteraction 18. El grafo local ampliado incluye pruebas y scripts y registra 105 para el controlador. Ambos excluyen el bundle.

Graphify dejó sin símbolos cuatro archivos, incluidos índices de reexportación. Para los ciclos, la auditoría recorre importaciones y reexportaciones estáticas locales del JavaScript emitido en memoria por TypeScript. La métrica excluye imports dinámicos y tipos borrados. Los dos ciclos anteriores pasaban por el índice de formas.

Los cinco contratos Host originales pasaron de 199 a 183 miembros de primer nivel. InkRenderer recibe vistas de lectura de herramientas y dibujo, y Focus agrupa sus superficies. Parte de la reducción proviene de esa agrupación. Las nuevas interfaces de dependencias se cuentan aparte. Persisten contratos amplios, especialmente entre herramientas e interfaz, y el controlador conserva la medición de geometría y los adaptadores de eventos.

## Verificación

Desde la raíz con Node 24 y Graphify disponible en PATH, ejecutar en PowerShell

```powershell
npm.cmd test
npm.cmd run build
node scripts/audit-architecture.mjs --graphify
node scripts/bench-canvas.mjs
```

La auditoría copia las fuentes a un directorio temporal y muestra la ruta del grafo. Admite como primer argumento una carpeta src de otra revisión. Sin la opción de Graphify ejecuta solo el análisis TypeScript. Una dependencia circular de ejecución produce un código de salida distinto de cero.

Pasaron 596 pruebas en 107 suites. Dos compilaciones de producción consecutivas dieron hashes SHA-256 idénticos para main.js, styles.css y manifest.json. El ensayo de Node alternó versiones en orden 3.6, 3B, 3B, 3.6, con siete repeticiones por proceso y 200 trazos de 50 movimientos por repetición. Medianas de las 14 lecturas por versión, 660,8 y 668,4 ms respectivamente (+1,1 %). Las medianas por proceso fueron 670,2, 677,9, 655,9 y 644,2 ms en el mismo orden. La variación entre procesos limita la interpretación de la diferencia. La simulación carece de GPU, reloj de pantalla y S-Pen físico.
