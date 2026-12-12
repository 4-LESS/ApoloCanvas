# Fase 5.3 · Validación de integración

12 de diciembre de 2026 · `feat/zoom-pan` · revisión ejecutable `4d41b86` · base `main` y remoto `3e8e0ca`.

**Resultado.** Validación de integración aprobada para preparar 5.4. La validación en tablet se realizó con la versión 0.1.0, antes del cambio de metadatos de 5.4. Esta comprobación cubre la distribución y navegación de Focus. Los criterios de estabilidad de 1.0 siguen en el [plan](../planning/IMPLEMENTATION_PLAN.md).

## Reproducción en PC

1. Exportar los archivos versionados a un directorio vacío mediante `git archive --format=tar -o source.tar 4d41b86` y extraer con `tar -xf source.tar -C <directorio>`. Usar Node 24.15.0 y npm 11.4.2 en Windows.
2. Desde la copia ejecutar `npm ci --no-audit --no-fund` y `npm test`. Se instalaron 41 paquetes. Pasaron 488 pruebas en 92 suites, sin fallos, omisiones ni cancelaciones.
3. Ejecutar dos veces `npm run build` y `node --check main.js`. Ambos ciclos de TypeScript y esbuild finalizaron correctamente. Comparar los tres archivos con `Get-FileHash` y con `sha256sum` en Android. Los hashes siguientes corresponden a los archivos de distribución de Windows y Android, incluidos sus finales de línea.
4. Analizar el CSS con esbuild en modo CSS. Cero advertencias. El bundle de producción carece de referencia a sourcemap y de Shizuku. Sus módulos externos detectados son `obsidian`, `@codemirror/state` y `@codemirror/view`.

| Archivo | Bytes | SHA-256 |
|---|---:|---|
| main.js | 624449 | `fea9ae608a0d2f04c70d90fd9fae94b95d55e7a07b348522d9a1c2f6128b87df` |
| styles.css | 182484 | `b36ccc5f398856026b4eac1f9b44e09225335ddbb00dee416783d333a50021a5` |
| manifest.json | 272 | `c825c2f54e19e0b25815447833d3bc74ca5082866940b7b72fa0dbe992ff67e7` |

## Revisión frente a main

- `git diff --check main...4d41b86` sin errores. La revisión abarca 24 archivos antes del informe. Sin commits exclusivos de main en el momento de verificar.
- Revisados los cambios en navegación, cámara, rasterización, límites de historial, retorno al editor, controles, estilos, pruebas y documentación. La ruta de edición filtra por caja y el guardado conserva el documento completo. La cola compartida y el formato V2 quedan fuera de los cambios de esta rama.
- La primera instalación limpia pasó 487 pruebas, pero el lockfile declaraba 2.0.0 en dos campos raíz. Se alinearon con 0.1.0 sin alterar dependencias. [Prueba añadida](../../tests/ReleaseMetadata.test.ts) para cotejar identificador y versión en los tres archivos de metadatos. Se repitió la instalación desde cero tras la corrección.

## Galaxy Tab S10+ · SM-X820

Android 17, Obsidian 1.15.1, orientación horizontal, 2800 × 1752, tema oscuro. Verificación mediante ADB sobre una nota existente con dos cajas, escritura libre y diagramas. Sin instalación adicional ni edición de contenido.

| Caso | Resultado observado |
|---|---|
| Recarga | Los tres archivos instalados coincidían con el build, pero la sesión abierta aún mostraba los controles anteriores. Tras reiniciar Obsidian aparecieron los iconos correctos y desapareció el tirador lateral. |
| Entrada | Primera apertura al 90 %, acento completo, barra inferior reubicada y herramienta seleccionada conservada. |
| Controles | Salida a la izquierda y menú a la derecha. Se abrió el panel de fondo, espaciado y acento sin cambiar opciones. |
| Cámara | Reducción hasta 50 %, reapertura al 50 %, ajuste al 100 % y ampliación hasta 400 % con los botones. |
| Retorno | Salida por icono y por Escape. Regresaron la barra, el zoom del editor al 100 %, las cajas y la tinta exterior. Se restauró el modo lectura. |
| Transición | En una captura de salida al 50 % se decodificaron 30 fotogramas a 1400 × 876. La región central mantuvo píxeles de tinta visibles. Es una comprobación puntual, sin medición de FPS ni garantía de continuidad de cada trazo. |
| Integridad | Las huellas del Markdown, JSON global y manifiesto permanecieron iguales desde antes del reinicio. Las de ambos SVG permanecieron iguales desde antes de la primera salida hasta el regreso a lectura. |

**Pendiente para la validación de uso diario.** Lápiz físico y palma, pellizco multitáctil, teclado, rotación, movimiento reducido, edición persistente, sincronización entre dispositivos y sesiones prolongadas. Ver [matriz de Focus](../architecture/PLAN_FOCUS.md).

## Fase 5.4 · Verificación de v0.2.0

Se actualizaron los metadatos de npm y Obsidian. La compilación de producción mantiene el mismo JavaScript y los estilos de la validación en tablet. El manifiesto 0.2.0 en Windows mide 272 bytes y su SHA-256 es 12a661d607b304b85afc0e4b204e3011126a0bb1c3b7d293633597033debbf47.

En una exportación limpia con core.autocrlf activo, Git convertía los saltos de línea del JavaScript a CRLF y esbuild volvía a LF. Se fijó LF para main.js en .gitattributes. El control de entrega compara las huellas de los tres artefactos antes y después de compilar, ejecuta las 488 pruebas y verifica la sintaxis de JavaScript y CSS. La referencia de Git para reproducir esta entrega es v0.2.0.

## Madurez 1

12 de diciembre de 2026 · bug/save-per-note · eb1d6e2. Pasaron 529 pruebas en 92 suites, compilación y comprobación sintáctica de main.js.

- Vault simulado. A1 bloqueada, B1 y A2, dos vistas y diez notas leídas desde instancias nuevas. Se compararon trazos, geometría, estilos y cajas. Se inyectaron errores, cambios externos, renombre, borrado y descarga.
- Chromium 159 con IndexedDB real y vault simulado. Recarga antes del guardado tras confirmar la copia local. Se restauraron dos trazos y se retiró el registro. Una página independiente mostró el SVG de 800 × 240 con 677 píxeles azules.
- En CodeMirror dentro de Chromium, la línea 11 mantuvo su anclaje en 186,875 px al alternar 100 %, 200 %, 250 %, 300 % y 400 %. Focus y lectura de Obsidian se probaron con DOM simulado.

### Galaxy Tab · 12 de diciembre de 2026

El usuario confirmó el funcionamiento general en tablet. Recorrido de referencia sin mediciones de rendimiento:

1. Recargar el plugin actualizado. Alternar A1, B1 y A2 en dos notas de prueba con tinta libre y en caja. Reabrir ambas.
2. Al 200 %, insertar cinco párrafos antes del esquema. Cambiar enseguida de nota y comparar posición en edición y lectura al volver.
3. Entrar y salir dos veces de Focus, ampliar al 400 % y escribir junto al borde derecho. Comprobar nitidez, barra, zoom y ambos ejes de desplazamiento al volver.
4. Tras guardar sin avisos pendientes, desactivar el plugin, verificar el SVG de la caja en lectura y reactivarlo.

## Madurez 2.1 y 2.2

12 de diciembre de 2026 · feat/tablet-diagnostics · 63e4289. Pasaron 533 pruebas en 92 suites y la compilación de producción. En Chromium 159 con IndexedDB real y vault simulado se reabrieron 24, 396 y 8.000 trazos sin revisiones pendientes. Se registraron intervalos en las cuatro categorías de animación. Queda repetir [el protocolo en Galaxy Tab](TABLET_TESTS.md).

### Primera medición en tablet

Informes del usuario del 12 de diciembre de 2026. Vista horizontal de 1400 × 876 y densidad 2. El primer informe identifica S10 a 120 Hz. Se asume que la segunda muestra sin etiqueta corresponde a la escena corta y que se mantuvo el dispositivo. Los FPS estiman intervalos de animación. La latencia mide evento a pintado en software.

| Escena | FPS escritura | FPS desplazamiento | FPS zoom | Latencia mediana / P95 | Pico gráfico estimado |
|---|---:|---:|---:|---:|---:|
| Corta | 120 | 116 | 107 | 11,6 / 13,1 ms | 71,6 MiB |
| Mixta | 120 | 118 | Sin muestra | 11,6 / 13,4 ms | 103,6 MiB |
| Estrés | 68 | 92 | 70 | 12,2 / 20,6 ms | 460,7 MiB |

El zoom de la corta procede de la primera pasada sin escritura. En estrés, 30 de 600 intervalos de escritura superaron 16,67 ms. Focus registró solo cinco intervalos, uno de 499,9 ms. El usuario observó mayor lentitud en edición y dentro de Focus. Faltan muestras para caracterizar la escritura sostenida en Focus. El pico de memoria por sí solo no identifica una fuga ni el coste de una caché concreta.

## Perfilado interno

12 de diciembre de 2026 · hito 2.3.1 · v0.2.1 · build 0c6972e27c21 · 09d3cf9. Dos compilaciones de producción idénticas, sintaxis de main.js y 537 pruebas aprobadas. [Protocolo en tablet](TABLET_TESTS.md). Resultados de estrés a continuación.

Chromium 159 en PC con IndexedDB real, vault en memoria y sin UI de Obsidian. Cinco ediciones por escena, añadiendo cada vez un trazo sintético a la primera caja, encolando y vaciando inmediatamente esa nota. Se repitió con perfilador activado tras restaurar los archivos originales. Las medianas de extremo a extremo incluyen la copia, el diario y la confirmación. No incluyen espera de autoguardado.

| Trazos iniciales | Sin perfilador | Con perfilador | Copia síncrona mediana | SVG generados en cinco guardados |
|---|---:|---:|---:|---:|
| 24 | 2,4 ms | 2,2 ms | 0,2 ms | 5 |
| 396 | 14,7 ms | 12,6 ms | 1,8 ms | 15 |
| 8.000 | 380,2 ms | 366,5 ms | 40,0 ms | 50 |

En estrés hubo cinco escrituras protegidas y 50 generaciones de SVG. La generación acumuló 919,8 ms y las huellas de contenido 366,3 ms. La llamada síncrona al almacén IndexedDB tuvo una mediana de 28,8 ms. La reapertura en frío recuperó 29, 401 y 8.005 trazos, sin revisiones pendientes. El orden fijo y el tamaño de la muestra impiden inferir una mejora por activar el perfilador. Tampoco se midió el almacenamiento físico de la tablet. Candidato para 2.3.3: evitar la regeneración de cajas intactas manteniendo la detección de cambios externos.

### Galaxy Tab S10 · Estrés en 2.3.1

Build 0c6972e27c21 confirmada en ambos informes. Una pasada por modo, cinco levantamientos del lápiz en cada una. Orientación horizontal, 1400 × 876, densidad 2. Frecuencia sin especificar. La pasada de Focus incluye la vuelta al editor. Los tiempos están en milisegundos.

| Indicador | Editor | Pasada con Focus |
|---|---:|---:|
| Movimiento del lápiz, P95 | 0,7 | 0,2 |
| Levantar el lápiz, mediana / máximo | 109,8 / 115,8 | 42,5 / 57 |
| Evento a pintado, mediana / P95 | 12,5 / 158,9 | 10,7 / 91,1 |
| Reconstrucción del índice, cantidad / mediana / máximo | 8 / 82 / 129 | 7 / 0,5 / 150,5 |
| Copia del documento, mediana | 22,6 | 39,7 |
| Historial, mediana | 1,6 | 1,1 |
| Persistencia, cantidad / mediana / máximo | 3 / 1427,7 / 1450,6 | 4 / 924,6 / 4904,7 |
| Generaciones SVG | 30 | 40 |
| Pico gráfico estimado / caché en ese pico (MiB) | 117,3 / 53,8 | 309,5 / 217,1 |

En el editor, las ocho reconstrucciones superaron 50 ms. CanvasController.end llama a rebuildIndex y persistSoon incluso al añadir un trazo simple. El índice se vacía y repuebla con todos los elementos de la superficie. Comparar la inserción incremental con una reconstrucción completa y conservar esta última si cambia la geometría de otros elementos. Los tiempos anidados no se suman y las series agregadas no permiten atribuir cada pausa a un evento concreto.

En Focus se midieron 157 ms de entrada y 259,9 ms de salida síncronas. El intervalo máximo entre fotogramas fue 824,8 ms en diez muestras. Las dos copias de transición sumaron 2,9 ms. Los siete guardados entre ambas sesiones generaron diez SVG cada uno en promedio. La duración asíncrona incluye esperas y no equivale a bloqueo del hilo principal. Ambos informes terminaron sin notas pendientes.
