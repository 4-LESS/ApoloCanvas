# Apolo Canvas · Plan de implementación

Actualizado el 13 de diciembre de 2026 · Galaxy Tab S10 y PC · Uso personal

**Integración actual.** [Canvas y Apolo Live Sync](../architecture/SYNC_SPLIT.md) tienen compilaciones y repositorios independientes. Validación física pendiente.

**Meta de 1.0.** Tomar apuntes durante una clase de dos horas, alternar entre escritura libre, cajas y teclado, sincronizar y retomar en el PC con toda la tinta en su sitio. El segundo criterio es que cambiar un gesto o un menú se pueda hacer sin modificar el guardado ni reconstruir la cámara.

Este documento sustituye el plan de construcción inicial, disponible en `git show 22594b7:IMPLEMENTATION_PLAN.md`. [PLAN_FOCUS.md](../architecture/PLAN_FOCUS.md) conserva las decisiones y pruebas específicas de Focus. Las cuatro fases siguientes corresponden a la madurez del plugin. La integración de ramas llegó por separado al cierre funcional de zoom y Focus y a la limpieza 5.1 en `a942475`. La [consolidación documental](ROADMAP.md) de 5.2 está completa. La [validación 5.3](../releases/VALIDATION.md) está completa. El [PR #10](https://github.com/4-LESS/ApoloCanvas/pull/10) reúne la integración 5.4 para v0.2.0.

## Punto de partida

- Existen escritura libre, bloques anclados, motores de lápices y formas, lazo, historial, perfiles, favoritos, vistas SVG y navegación con zoom. Conservar la lectura de documentos existentes y el formato V2 durante las extracciones.
- Focus usa papel propio, cámara por caja y la misma barra y capa de tinta. Mantener los controles simétricos, la entrada inicial al 90 %, el retorno a la cámara recordada y el crecimiento persistente solo cuando la tinta lo exige o el usuario ajusta la altura.
- La última salida de Focus compone el editor antes del fundido. Las copias temporales de tinta y resaltador tienen un coste de memoria que falta medir. La primera captura de salida en tablet no mostró cuadros vacíos.
- [CanvasController](../../src/engine/CanvasController.ts) compone los servicios por vista y gestiona su ciclo de vida. [styles.css](../../styles.css) se ensambla a partir de los módulos de src/styles. [PersistenceQueue](../../src/io/PersistenceQueue.ts) mantiene revisiones por nota.
- Base local de la limpieza 5.1 con 487 pruebas aprobadas, compilación de producción y análisis sintáctico de CSS sin advertencias. Las pruebas con DOM simulado no acreditan rendimiento, composición de pantalla ni sincronización real.

## Cómo trabajar mientras se refina la interfaz

En cada iteración elegir una tarea real, registrar el comportamiento actual y cambiar una sola interacción. Guardar una prueba de regresión para la lógica y un resultado en tablet para la parte visual. Separar el cambio de comportamiento del commit de extracción interna. Usar ramas como `bug/save-per-note`, `feat/tablet-gestures` o `refactor/camera`.

Se pueden mejorar controles desde la fase 1. Obtener las mediciones de la fase 2 antes de optimizar el renderizador. En fase 3 volver a ejecutar la misma escena después de cada extracción. Si aparece una regresión, revertir únicamente esa extracción y conservar el caso de prueba.

### Interacciones que deben sobrevivir a cada cambio

| Tarea en la tablet | Resultado observable |
|---|---|
| Anotar en mitad de una clase | El primer punto coincide con la punta, incluso al interrumpir el zoom. Apoyar la palma no desplaza la página ni interrumpe el trazo. |
| Pasar de escribir a navegar | Dos dedos conservan el punto bajo el gesto. Levantar un dedo o recibir una cancelación no deja tinta, saltos ni capturas de puntero activas. |
| Abrir una caja con la barra vertical sobre la sidebar | La misma barra se desplaza al borde equivalente, conserva herramienta, color y grosor y vuelve a su lugar al salir. Repetir en ambos lados y en horizontal. |
| Editar o salir de Focus | Entrada y salida a la izquierda, opciones a la derecha. El acento sigue visible. Probar al 50 %, 90 %, 100 % y 400 %, con resaltador y con tinta fuera de pantalla. Sin fotogramas vacíos ni duplicados. |
| Escribir junto al borde inferior | El papel se amplía antes de alcanzar el límite. Abrir y cerrar sin escribir no agranda el bloque. Tras crecer, los bloques siguientes conservan sus anclajes. |
| Cambiar a teclado y rotar | El texto conserva el cursor, los menús permanecen alcanzables y la barra evita el teclado. El modo lápiz no abre el teclado por accidente. |
| Cambiar tema o reducir movimiento | Comprobar tema claro y oscuro, contraste, estados pulsado y seleccionado, etiquetas accesibles e interacción sin animación. |

## Fase 1 · Estabilidad e integridad de datos

**Implementada en bug/save-per-note** con validación local. Funcionamiento confirmado por el usuario en tablet.

1. [x] Escribir primero una prueba con reloj y adaptador controlables. Intercalar A1, B1 y A2, bloquear la primera escritura y comprobar desde disco que quedan A2 y B1. Repetir con dos vistas de una misma nota.
2. [x] Sustituir el único pendiente por entradas por documento con identidad estable, revisión creciente y última instantánea. Mantener inicialmente la serialización de escrituras físicas. Fusionar solo las pendientes de la misma nota. Permitir vaciar una nota o todas y esperar también los trabajos en vuelo.
3. [x] Conservar la última revisión hasta confirmar los archivos necesarios. Inyectar fallos al escribir tinta global, SVG y manifiesto. Reintentar con espera limitada, impedir que una revisión antigua sobrescriba una nueva y ofrecer reintento manual con aviso persistente.
4. [x] Definir recuperación local ante cierre inesperado. Registrar la revisión recuperable antes de iniciar la escritura, retirarla al confirmar y comparar con cambios externos al reabrir. Ante conflicto conservar ambas versiones y pedir elección. Probar renombre, movimiento, borrado y descarga del plugin sin recrear notas borradas.
5. [x] Cerrar regresiones visuales de zoom, nitidez, scroll y restauración de Focus. Insertar cinco párrafos antes de un esquema y verificar posición en edición, lectura y reapertura. Comprobar el SVG sin plugin en Chromium.
6. [x] [Repetir en Galaxy Tab](../releases/VALIDATION.md#madurez-1) con Obsidian.

**Cierre.** Alternar rápidamente diez notas con marcas identificables, vaciar, destruir la instancia y abrir desde almacenamiento sin reutilizar caché. Comparar identificadores, geometría, estilos y cajas. Tras un fallo inducido, cada edición debe quedar confirmada o recuperable con aviso visible. Bloquear la siguiente migración del guardado si alguna se pierde silenciosamente.

## Fase 2 · Experiencia nativa y medición en Galaxy Tab

- [x] **2.1** Ampliar el HUD opcional del S-Pen con intervalos de fotogramas, tiempo de evento a dibujo, trazos visibles, tamaño estimado de mapas de bits, descartes de palma y guardados pendientes. Limitar las muestras en memoria. Desactivado, evitar recopilar trazas y contenido de notas.
- [x] **2.2** Preparar tres notas reproducibles con una caja corta, una clase mixta y una nota de estrés de diez páginas con 8.000 trazos. Registrar versión, dispositivo, frecuencia activa, orientación y zoom.
- [x] **2.2 · Primera medición.** [Resultados de la tablet](../releases/VALIDATION.md#primera-medición-en-tablet). Se puede comenzar 2.3.1.

### 2.3 · Rendimiento y refactorización selectiva

Mantener el formato V2 y la recuperación de fase 1. Separar en commits la extracción interna y el cambio de comportamiento. Comparar antes y después con la misma escena. Según el perfilado de la S10, empezar por el índice incremental de 2.3.5 para trazos simples, después abordar 2.3.3. Ver el [orden propuesto](ROADMAP.md).

- [x] **2.3.1 · Perfilado interno.** [Implementación y prueba local](../releases/VALIDATION.md#perfilado-interno). Contrastado en Galaxy Tab S10 con la escena de estrés. Medir por separado tiempo de CPU y espera de E/S en captura de revisiones, IndexedDB, serialización y generación de SVG. Cronometrar historial, índice espacial, dibujo, caché, entrada y salida de Focus. Registrar mediana, P95, máximo, tamaño de muestra y pausas superiores a 50 y 100 ms. Distinguir escritura continua de levantar el lápiz. Separar memoria de capas, caché y copias de transición. Medir también con el HUD apagado mediante perfilado externo cuando sea posible.
- [ ] **2.3.2 · Caché gráfica de 3.4.** Extraer la gestión de imágenes de trazos. Si domina el pico, limitar por bytes y descartar primero las menos recientes. Comprobar liberación al cerrar, nitidez al ampliar y coste de volver a una página ya visitada. Conservar la geometría vectorial.
- [ ] **2.3.3 · Cambios por documento de 3.5.** Registrar por revisión las altas, modificaciones, bajas y cajas afectadas. Incluir la caja de origen y destino al mover tinta. Invalidar también por cambios de estilo y geometría. Evitar regenerar SVG intactos. Conservar la última revisión recuperable hasta confirmar todos los archivos. Repetir fallos inducidos, cambios externos y reapertura de diez notas.
- [ ] **2.3.4 · Historial de 3.5.** Reutilizar esos cambios para operaciones reversibles. Empezar por añadir y borrar. Probar movimientos, estilos, borrado parcial y acciones agrupadas. Mantener las instantáneas para operaciones aún sin migrar. Verificar que deshacer en Focus conserva los trazos externos.
- [ ] **2.3.5 · Trabajo visual de 3.2 y 3.4.** Medir el índice de la superficie activa y limitar la actualización a elementos afectados. Reutilizar el fondo solo si coinciden revisión, geometría, desplazamiento, escala y tema. Conservar el documento completo al guardar. Comprobar retorno sin parpadeos y restauración de ambos ejes.
- [ ] **2.3.6 · Comparación.** Hacer [tres recorridos por escena](../releases/TABLET_TESTS.md) antes y después de optimizar y 30 ciclos de Focus. Registrar memoria inicial, máxima y final. A 120 Hz el presupuesto es 8,33 ms. Medir punta a pantalla con cámara externa si está disponible. El HUD solo mide el tramo de software.

### 2.4 y 2.5 · Interacciones y uso diario

- [ ] **2.4** Repetir la tabla de interacciones con palma, S-Pen, dedos, rotación y teclado. Registrar falsos rechazos, interrupciones y zonas incómodas. Ajustar una variable por prueba.
- [ ] **2.5** Probar una clase de dos horas, suspensión y reanudación. Sincronizar tablet → PC → tablet y verificar ediciones simultáneas sobre copias de prueba. Comparar trazos, enlaces, fondos, acentos y alturas tras reabrir.

**Cierre.** Adjuntar resultados por escena y fijar presupuestos de rendimiento a partir de la línea base real. Exigir memoria estabilizada tras ciclos repetidos, cero pérdida de tinta y ausencia de saltos reproducibles en las tareas diarias. Los antiguos objetivos de 120 FPS y menos de 5 ms quedan como aspiraciones hasta disponer de mediciones comparables.

### Experimento opcional de sincronización

Tras 2.3.4, ensayar [tinta en vivo sobre Tailscale](../architecture/LIVE_SYNC.md) en una capa temporal. En fase 3 evaluar la colaboración con 3.5 y 3.6. Antes de activar escrituras compartidas probar desconexiones y relevo del escritor en copias aisladas.

## Fase 3 · Arquitectura y refactorización incremental

Revisar primero los módulos extraídos y sus resultados en 2.3. En 3.2 completar el ciclo de vida de Focus. En 3.4 integrar caché y capas. En 3.5 incorporar el historial incremental y centralizar la sesión. Si alguna extracción se pospuso, retomarla en su fila original.

**Regla de dependencia.** La entrada produce intenciones. La sesión decide qué operación aplicar. El documento conserva la tinta y su historial. La cámara proyecta coordenadas. El renderizador recibe una vista de solo lectura. Los adaptadores de Obsidian y almacenamiento quedan en los bordes. Una vista filtrada de Focus nunca sustituye al documento completo que se guarda.

| Orden y módulo propuesto | Responsabilidad que se extrae | Prueba que permite retirar la ruta anterior |
|---|---|---|
| 3.1 · CameraController | Reutilizar [ViewportMath](../../src/engine/ViewportMath.ts). Una cámara por superficie con zoom, límites, proyección inversa, gestos y cancelación de animaciones. Sin DOM. | Ida y vuelta entre pantalla y documento, punto focal estable, zoom sin acumulación y cambio de tamaño. |
| 3.2 · FocusSession | Administrar entrada, edición, salida y cancelación. [FocusView](../../src/ui/FocusView.ts) conserva DOM y animación. Recibir la barra y las capas existentes desde la sesión. | Salir con botón, Escape, cambio de nota o destrucción durante una transición. Una barra, cero observadores huérfanos y restauración del editor. |
| 3.3 · InputController | Clasificar lápiz, palma, desplazamiento, pellizco y selección. Resolver prioridad y captura del puntero sin acceder al almacenamiento. | Reproducir secuencias de eventos con cancelación, cambio de herramienta y lápiz durante una animación. |
| 3.4 · InkRenderer | Poseer capas, cachés, densidad de píxeles, recorte e invalidación. Consumir geometría calculada una vez por fotograma. | Dibujar, borrar y resaltar a distintas escalas. Comparar con las escenas de fase 2 y verificar liberación de recursos. |
| 3.5 · DocumentSession e historial | Centralizar cambios, revisiones, selección y deshacer por documento. Conectar la cola de fase 1 mediante una interfaz pequeña. | Deshacer en Focus conserva tinta externa. Cambiar de archivo no mezcla historial ni persistencia. |
| 3.6 · Adaptador del editor | Encapsular CodeMirror, anclajes, scroll y medición de bloques. Mantener CanvasController como coordinador de creación, conexión y cierre. | Insertar texto, plegar, rotar y alternar lectura sin deriva o listeners duplicados. |
| 3.7 · Estilos por componente | Extraer tokens, base, superficies, barra, estuche, menús y Focus. Generar un único styles.css en desarrollo y producción con orden de cascada explícito. | Comparar capturas antes y después en ambos temas y orientaciones. Verificar que la compilación repetida sea idéntica. |

**Método de extracción.** Para cada fila, capturar primero el comportamiento público, introducir el módulo detrás de la llamada existente, mover el estado junto a sus operaciones y eliminar el camino sustituido. Evitar pasar el controlador completo como dependencia. Cada módulo libera sus propios temporizadores, eventos y observadores. Migrar gradualmente las pruebas que dependen de campos privados.

**Cierre.** Cambiar los límites de zoom solo requiere tocar la cámara y sus pruebas. Ajustar el rechazo de palma solo afecta a entrada. Cambiar la posición de un botón queda en la vista y sus estilos. El coordinador deja de contener algoritmos de dibujo, reconocimiento de gestos y escritura de archivos. Revisar dependencias circulares y repetir fases 1 y 2.

## Fase 3B · Consolidación arquitectónica

[Fase 3B](../architecture/PHASE_3B.md) implementada y verificada en escritorio. El documento describe los diez hitos, la migración de los comandos internos, la medición de rendimiento y los límites del análisis. Pendientes las [pruebas en tablet](../releases/TABLET_TESTS.md) y la validación de Live Sync entre PC y tablet.

## Fase 3C · Deuda técnica priorizada

El [Plan 3C](../architecture/PHASE_3C_PLAN.md) se completó hasta 3C.11 con 602 pruebas aprobadas, cero ciclos estáticos de ejecución y build reproducible `4467404ac803`. Queda la [validación en tablet](../releases/TABLET_TESTS.md).

## Fase 3D · Aislamiento de cajas y persistencia SVG

Completada y estabilizada (3D.1–3D.13 + soporte multi-vista) según [PHASE_3D_PLAN.md](../architecture/PHASE_3D_PLAN.md) con 626 pruebas aprobadas, 0 colecciones estáticas en `BoxRegistry`, leases contabilizados en controlador/CM6/lectura, separación de `boxRenderMetadata` respecto a `document.boxes` en `PersistenceQueue.stage()`, serialización SVG aislada en `src/io/svg/`, pestaña de ajustes extraída a `src/ui/settings/`, tipos por dominio en `src/core/types/`, tinta simultánea en múltiples vistas Markdown y ventanas con PDF, 0 ciclos estáticos y build reproducible `577f7ad08131`. Queda la [validación en tablet](../releases/TABLET_TESTS.md).

## Fase 4 · Preparación de versión estable

- [x] Documentar instalación personal, ubicación real de datos, recuperación y límites conocidos en [README](../../README.md). Crear el [registro de cambios](../releases/CHANGELOG.md).
- [ ] Al preparar cada versión, revisar las instrucciones, unificar nombres y versiones en manifiesto, paquetes y etiqueta, y actualizar el registro de cambios.
- [ ] Automatizar en una instalación limpia con Node compatible con los tests TypeScript. Ejecutar `npm ci`, `npm test`, `npm run build`, validación CSS y comprobación de artefactos versionados. Fallar si el build deja diferencias inesperadas.
- [ ] Preparar diagnóstico local exportable con versión, métricas agregadas y errores sin rutas, texto o trazos personales. Comprobar que pueda apagarse.
- [ ] Ensayar actualización y vuelta a la versión previa sobre una copia del vault. Preservar los lectores de formatos anteriores y probar recuperación antes de modificar el formato en disco.
- [ ] Registrar la matriz final con commit, dispositivo, escena, medición, resultado y problemas pendientes. Adjuntar el procedimiento de restauración y los artefactos probados.

**Decisión de 1.0.** Requerir las cuatro fases verificadas, dos sesiones reales de clase sin pérdida de datos, sincronización de ida y vuelta, recuperación tras fallo inducido y rendimiento dentro de los presupuestos acordados. Bloquean la versión la corrupción, la pérdida de trazos, el desplazamiento persistente de anclajes y los gestos que impiden seguir escribiendo. Registrar los detalles cosméticos restantes para la siguiente actualización.

## Alcance heredado y seguimiento

Conservar como regresiones del plan anterior los enlaces de lazo, navegación y backlinks, lectura de SVG, perfiles, borrado parcial y reconocimiento de formas. Verificar qué funciona en el vault antes de ampliar integración con el grafo, gestos de tachado o reconocimiento por pausa. Evaluar cambios de índice espacial, buffers y framework de UI solo con un problema reproducible. Shizuku queda fuera del alcance.

Para cerrar cada hito actualizar la versión de desarrollo en manifest.json, package.json y el archivo de bloqueo. Indicar el hito en milestone y en la descripción del manifiesto. Ejecutar npm run build y después npm test. La compilación de producción genera build con doce caracteres de SHA-256 del paquete JS antes de insertar la huella y de los estilos con saltos de línea normalizados. Registrar versión, hito, build, commit y validación pendiente. No reutilizar una etiqueta publicada para una build local.

| Fecha | Hito y commit | Evidencia | Pendiente |
|---|---|---|---|
| 2026-12-11 | Integración 5.1 · `a942475` | Cámara antigua y estilos obsoletos retirados, herramientas locales ignoradas, sin referencias a Shizuku en código ni dependencias. Build y 487 pruebas correctas. | Verificación visual en Galaxy Tab, fases 5.2 a 5.4 de integración. |
| 2026-12-12 | Integración 5.2 · Documentación | Guía de uso, recuperación, arquitectura, historial y planes consolidados. | Validación limpia 5.3 y publicación 5.4. |
| 2026-12-12 | Integración 5.3 · 4d41b86 | [Validación](../releases/VALIDATION.md) de versiones, 488 pruebas, builds y Galaxy Tab. | Integración en Git 5.4. |
| 2026-12-12 | Integración 5.4 · v0.2.0 | [PR #10](https://github.com/4-LESS/ApoloCanvas/pull/10), versiones alineadas y [revisión de ramas](ROADMAP.md). | Madurez 1 · aislamiento de guardados por documento. |
| 2026-12-12 | Madurez 1 · 15c2029, aa73ff3, bb973de | Guardado, fallos y recuperación local. | Validado por el usuario. |
| 2026-12-12 | Madurez 1 · c054dde, 2a17755, eb1d6e2 | 529 pruebas y build correctos. Anclajes, Focus y conflictos. | Validado por el usuario. |
| 2026-12-12 | 2.1 · 0a2f6c6 | HUD e informe local. 531 pruebas. | Medición en tablet. |
| 2026-12-12 | 2.2 · 63e4289 | Tres escenas, reapertura en frío, 533 pruebas. | Tres pasadas por escena. |
| 2026-12-12 | 2.3.1 · 09d3cf9 | v0.2.1 · 0c6972e27c21 · 537 pruebas. Perfilado de tres escenas en Chromium. | Perfil de estrés recibido. Repetir tras optimizar. |
| 2026-12-13 | Fase 3.1 + 3.7 · 5cb6033 | v0.3.0 · 393c77dc2929 · CameraController (612 líneas) y 8 módulos CSS validados con esbuild · 562 pruebas | Extracción profunda de 3.2 FocusSession → 3.6 EditorAdapter; validación manual 2.3.6/2.4/2.5 en tablet |
| 2026-12-13 | Fase 3.2 · 79b71c4 | v0.3.0 · 270223df3477 · FocusSession (446 líneas) extraído; CanvasController en 7,534 líneas · 567 pruebas | Extracción profunda de 3.3 InputController → 3.6 EditorAdapter; validación manual 2.3.6/2.4/2.5 en tablet |
| 2026-12-13 | Fase 3.3 · f955021 | v0.3.0 · d271aced5575 · InputController (472 líneas) extraído; CanvasController en 7,319 líneas · 573 pruebas | Extracción profunda de 3.4 InkRenderer → 3.6 EditorAdapter; validación manual 2.3.6/2.4/2.5 en tablet |
| 2026-12-13 | Fase 3.4 · 0544f73 | v0.3.0 · 3c0eabb078c1 · InkRenderer (1,129 líneas) extraído; CanvasController en 6,876 líneas · 578 pruebas | Extracción profunda de 3.5 DocumentSession → 3.6 EditorAdapter; validación manual 2.3.6/2.4/2.5 en tablet |
| 2026-12-13 | Fase 3.5 · 91e6765 | v0.3.0 · a3e01d9970c1 · DocumentSession (891 líneas) extraído; CanvasController en 6,320 líneas; Graphify DocumentSession grado 11 → 55 · 583 pruebas | Extracción profunda de 3.6 EditorAdapter; validación manual 2.3.6/2.4/2.5 en tablet |
| 2026-12-13 | Fase 3.6 · a908a87 | v0.3.0 · e550ab4469e2 · EditorAdapter (733 líneas) extraído; CanvasController en 5,775 líneas; Graphify EditorAdapter grado 25 · 587 pruebas · **Fase 3 (3.1–3.7) completada** | Poda opcional de wrappers privados residuales; validación manual 2.3.6/2.4/2.5 en tablet |
| 2026-12-13 | Fase 3B | v0.3.0 · 7663c399470c · 596 pruebas · 1.426 líneas · grado 93 sobre src | Validación física y Live Sync en dos dispositivos |
| 2026-12-13 | Fase 3D (3D.1–3D.13 + multi-vista) | v0.3.0 · 577f7ad08131 (reproducible) · 626 pruebas · 0 ciclos · `BoxRegistry` con leases por vista, `boxRenderMetadata` separado de `document.boxes`, multi-vista simultáneo, `src/io/svg/`, `src/ui/settings/`, `src/core/types/` | Validación física en Galaxy Tab y Live Sync entre dispositivos |
