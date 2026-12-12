# Arquitectura actual · Apolo Canvas

Estado de la integración a diciembre de 2026. Las extracciones propuestas están en la fase 3 del [plan de implementación](../planning/IMPLEMENTATION_PLAN.md).

## Recorrido de una edición

1. [main.ts](../../src/main.ts) registra comandos, ajustes, integración con Obsidian y coordinación de notas. La [extensión del editor](../../src/editor/ApoloSpaceExtension.ts) reconoce los bloques de escritura en Markdown.
2. [CanvasController](../../src/engine/CanvasController.ts) coordina entrada, selección, historial, cámara, ciclo de vida y pintado. Convierte el punto de pantalla a coordenadas del documento según la superficie activa. La tinta se vincula a una línea o a un bloque `space:<id>`.
3. [SpatialGrid](../../src/engine/spatial/SpatialGrid.ts) permite consultar elementos que intersectan el área visible. Las capas persistentes de tinta y resaltador se componen por separado. La capa transitoria muestra el trazo activo y las ayudas de edición.
4. [PersistenceQueue](../../src/io/PersistenceQueue.ts) copia el documento al encolar, mantiene caché por página, agrupa cambios durante una espera breve y serializa las escrituras. [ApnotePaths](../../src/io/ApnotePaths.ts) define las rutas. Ver el [ejemplo de almacenamiento](../../README.md).
5. [ApnoteWorkspace](../../src/io/ApnoteWorkspace.ts) coordina operaciones del vault y exportación. [ApnoteSync](../../src/io/ApnoteSync.ts) gestiona, entre otras tareas, cambios de ruta. [ApnoteZip](../../src/io/ApnoteZip.ts) implementa paquetes portátiles.

**Guardado por nota.** DocumentSaveQueue agrupa revisiones por ruta Markdown y serializa escrituras. El vaciado espera los trabajos en curso. Los errores transitorios admiten reintentos tras 1, 3 y 10 segundos. RecoveryJournal inicia una copia en IndexedDB al encolar y espera su confirmación antes de escribir en el vault. Solo elimina la revisión confirmada al terminar. InkWriteGuard compara huellas por vista y registra escrituras parciales. InkRecovery permite restaurar sobre una base coincidente o crear otra nota. El renombre traslada las revisiones y el borrado cancela las pendientes.

## Cámara y Focus

[ViewportMath](../../src/engine/ViewportMath.ts) separa las operaciones geométricas. [FocusView](../../src/ui/FocusView.ts) crea la superficie, proyecta el papel y anima la transición. El controlador conserva el estado de la nota y mueve la capa interactiva existente. La barra recibe los límites de la nueva superficie.

- La consulta visual y las herramientas se restringen a la caja activa. Guardar siempre el documento completo. Mantener los límites de deshacer de la sesión.
- La geometría DOM ya refleja la proyección de Focus. Aplicar una segunda escala desplazaría los trazos. Revisar [FocusedZoom.test.ts](../../tests/FocusedZoom.test.ts) al cambiar estas fórmulas.
- Con animaciones, se copian las capas secas visibles para cubrir el cambio de superficie. Al salir se pinta el editor antes del fundido. Cambios de altura, recorte o zoom pueden requerir recomponer la vista. Falta medir el coste en tablet.
- Las reglas de interacción y la verificación manual se mantienen en [PLAN_FOCUS.md](PLAN_FOCUS.md).

## Convenciones de interfaz

La barra y los paneles comparten la raíz de interfaz `.apolo-ui`. Mantener controles táctiles accesibles, iconos con nombre y los estados de selección cuando cambia la orientación.

- Registrar los disparadores de paneles con `data-apolo-popover-trigger="true"`. En [IconButton](../../src/ui/kit/IconButton.ts) usar `triggerForPopover: true`. Así [PopoverController](../../src/ui/kit/PopoverController.ts) puede distinguir el botón que alterna un panel de una pulsación exterior.
- Usar [AnchorPositioning](../../src/ui/kit/AnchorPositioning.ts) para ubicar paneles respecto al área visible con el teclado abierto.
- [styles.css](../../styles.css) se distribuye directamente. Al modificar reglas compartidas verificar el editor, Focus y el modo lectura en ambos temas.

## Dónde probar un cambio

| Área | Prueba inicial | Comprobación complementaria |
|---|---|---|
| Proyección | [ViewportMath](../../tests/ViewportMath.test.ts) y [ZoomHarmonization](../../tests/ZoomHarmonization.test.ts) | Pellizco fuera del centro y reinicio de zoom |
| Focus | [FocusSurface](../../tests/FocusSurface.test.ts) | Entrar y salir con resaltador y tinta externa |
| Recursos | [ApnoteBundle](../../tests/ApnoteBundle.test.ts) | Reabrir una copia de la nota desde otro dispositivo |
| Paneles | [KitAndPopovers](../../tests/KitAndPopovers.test.ts) | Tocar de nuevo el disparador, abrir otro panel y rotar |

Ejecutar `npm test` para el conjunto completo. Las pruebas del DOM simulado verifican secuencias de eventos y estado. Medir latencia y composición visual en el dispositivo.
