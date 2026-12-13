# Fase 3D propuesta · Aislamiento de cajas y persistencia SVG

**Estado** · **Completada y estabilizada (3D.1–3D.13 + multi-vista)**. Base 3C en `66a21b7`; cierre 3D en build reproducible `577f7ad08131` (626/626 pruebas, 0 ciclos estáticos). Queda pendiente la [validación física en tablet](../releases/TABLET_TESTS.md) (conservar `4467404ac803` como referencia).

## Evidencia y alcance

En [BoxRegistry](../../src/core/BoxRegistry.ts) hay nueve Map estáticos indexados por boxId, un Set de listeners compartido y una preferencia de tema predeterminado. El [postprocesador de lectura](../../src/main.ts) recibe ctx.sourcePath pero puede elegir el documento del controlador activo. La [cola](../../src/io/PersistenceQueue.ts) carga metadatos en el registro y lo consulta al guardar, renderizar y calcular el hash. Es una ruta plausible de contaminación entre notas. Falta reproducirla de extremo a extremo.

El grafo ampliado de 3C registra 40 aristas para BoxRegistry y 66 para PersistenceQueue. La cola tiene 1.764 líneas y [types.ts](../../src/core/types.ts) tiene 1.098. Las métricas sirven para comparar cambios bajo el mismo alcance. La corrección se decide con pruebas de comportamiento.

## A · Prioridad funcional

**Unidad de aislamiento** · Un registro por nota abierta, compartido por las vistas de esa nota. El plugin administra el ciclo de vida y entrega a DocumentSession, al editor y a lectura el registro de su documento. La identidad debe sobrevivir a un rename y distinguir rutas de carpetas distintas. Preferir la identidad del archivo cuando esté disponible. Resolver rutas completas en los límites de Obsidian y reservar una identidad local para documentos temporales. Conservar boxId, rutas de sidecars y formatos existentes.

| Hito | Trabajo y commit previsto | Evidencia para cerrar |
|---|---|---|
| [x] 3D.1 | `refactor(boxes): scope registry state to documents` · Reproducir primero la colisión con dos notas de igual nombre en carpetas distintas y el mismo boxId. Introducir registros de instancia, suscripción y liberación por consumidor. Mantener la preferencia global separada de valores por caja. | 607/607 pruebas (`tests/BoxRegistryIsolation.test.ts`), build `eff94f258b94`, 0 ciclos estáticos (`BoxRegistry` instanciable + `BoxRegistryManager` con conteo de referencias y rename; puente estático temporal a retirar en 3D.3). |
| [x] 3D.2 | `fix(boxes): resolve editor and reading state by source note` · Conectar CanvasController, BoxController, DrawingSession, Focus, SpaceDecorations, SpaceWidget y SpaceSyncController. En lectura resolver documento y registro desde ctx.sourcePath. Acotar selectores DOM a cada vista. | 608/608 pruebas, build `f386eef50f5b`, 0 ciclos estáticos (`editorInfoField` + `BoxRegistryManager` en CM6/lectura, aislamiento verificado entre dos notas CM6 con mismo `boxId`). |
| [x] 3D.3 | `fix(persistence): isolate pending box writes by document` · Hidratar el registro correcto al cargar. Capturar metadatos del documento al encolar y resolver destino de escrituras ante rename. Descartar respuestas obsoletas al cambiar de sesión. Retirar cualquier puente estático temporal. | 609/609 pruebas (`tests/BoxRegistryIsolation.test.ts` + suites de cajas/lazo/review migradas), build `6a53995da68a`, 0 colecciones estáticas en `BoxRegistry`, 0 ciclos estáticos. `PersistenceQueue` hidrata por nota y usa metadatos explícitos sin consultar estado global. |

Migrar cada ruta de lectura junto con su escritura. Si un paso intermedio necesita dos fuentes de verdad, unirlo al siguiente en un commit funcional. El bloque A se puede entregar por sí solo.

## B · Serialización SVG

| Hito | Trabajo y commit previsto | Evidencia para cerrar |
|---|---|---|
| [x] 3D.4 | `test(svg): capture serialization and preview behavior` · Fijar casos de referencia para SVG de página y caja, XML escapado, tema claro y oscuro, fondo personalizado, cuadrícula, trazos, formas, resaltador y compatibilidad con archivos anteriores. | 618/618 pruebas (`tests/SvgSerialization.test.ts`, 9 casos de referencia: `renderSvg`, `renderBoxSvg`, temas claro/oscuro, fondos, cuadrículas, trazos de presión/patrón/resaltador, formas rotadas, escape XML, `parseBoxSvg`, `computeBoxPreviewSvgHash`, inmutabilidad de entradas y trazos con mismo ID y geometría distinta). |
| [x] 3D.5 | `refactor(svg): separate serialization from persistence and preview` · Extraer renderizado y lectura a src/io/svg. Resolver tema y metadatos antes de llamar. Separar syncBoxPreviewSvg en un adaptador DOM. Aislar la caché de trazos por operación o documento y validar su invalidación. Conservar las exportaciones usadas por consumidores actuales. | 619/619 pruebas, build `38bdddec407a`, 0 ciclos estáticos. `PersistenceQueue.ts` reducido de 1.764 a 1.283 líneas; `src/io/svg/{SvgTypes,StrokeSvgCache,SvgSerializer,SvgParser,BoxSvgPreview}.ts` sin dependencias al DOM ni a `BoxRegistry` en serializador/parser/caché; corregida colisión de caché por ID con huella de puntos completa (`computePointsFingerprint`). |

La cola conserva la decisión de cuándo y dónde escribir. La construcción del SVG recibe datos explícitos y las vistas aplican el resultado al DOM. Detenerse aquí si los cambios opcionales carecen de beneficio concreto.

## C · Trabajo opcional e independiente

| Hito | Trabajo y commit previsto | Condición de entrada y cierre |
|---|---|---|
| [x] 3D.6 | `refactor(settings): extract settings tab` · Trasladar ApoloCanvasSettingsTab a src/ui/settings y pasar solo operaciones necesarias. | 619/619 pruebas, build `a6340e67987e`, 0 ciclos estáticos. `src/main.ts` reducido de 1.553 a 1.098 líneas; `SettingsHost` acotado a 11 miembros y `ColorPaletteHost` a 3 miembros sin referencias de vuelta a `main.ts`. |
| [x] 3D.7 | `refactor(types): split domain declarations` · Separar tinta, herramientas, cajas y favoritos por dominio. Conservar types.ts como punto de reexportación. Separar constantes de ejecución de importaciones solo de tipos. | 619/619 pruebas, build reproducible `42addf66a225` (dos builds consecutivas con SHA-256 idéntico en `main.js`, `styles.css` y `manifest.json`), 0 ciclos estáticos. Declaraciones separadas en `src/core/types/{boxes,tools,favorites,ink,defaults}.ts` con barrel `src/core/types.ts` y cero ciclos hacia el índice. |

## D · Estabilización tras auditoría (3D.8–3D.11)

| Hito | Trabajo y commit | Evidencia de cierre |
|---|---|---|
| [x] 3D.8 | `fix(boxes): count editor and reading view leases and rehydrate cached docs` (`3ba9444`) · Adquisición/liberación contabilizada en `ApoloSpaceSyncController` (CM6) y `MarkdownRenderChild` (modo lectura); rehidratación al recargar desde caché y al montar controlador. | 621/621 pruebas, build `4d97e688e851`. Destruir el controlador conserva el registro mientras siga abierto el editor CM6; cerrar la última vista vacía y libera el registro sin fugas tras 40 ciclos abrir/cerrar. |
| [x] 3D.9 | `fix(persistence): snapshot complete box metadata at stage time` (`8fc9751`) · `PersistenceQueue.stage()` captura el snapshot completo de `boxes` al encolar; `buildBoxRenderMeta()` deja de consultar `boxRegistries` vivos durante `flush()`. | 623/623 pruebas, build `db5af84b92c3`. Mutar o destruir el registro tras encolar y renombrar la nota con escritura pendiente preservan el snapshot original y el destino correcto. |
| [x] 3D.10 | `fix(svg): hash full stroke points in preview cache and scope persistence cache` (`a93bba1`) · `computeBoxPreviewSvgHash()` comparte `computePointsFingerprint()` con `StrokeSvgCache`; `PersistenceQueue` usa una instancia aislada de `StrokeSvgCache`. | 624/624 pruebas, build `b261ba41309c`. Cambios en puntos interiores, presión y geometría interior de formas invalidan el hash de vista previa. |
| [x] 3D.11 | `docs(phase-3d): update tablet protocol and final stabilization audit` (`628a142`) · Verificación completa (624/624 pruebas, 2 builds reproducibles con SHA-256 idéntico, Graphify sobre `src` sin ciclos) y sincronización de `TABLET_TESTS.md`. | Build reproducible `b261ba41309c`, 0 ciclos estáticos (`[]`). |
| [x] 3D.12 | `fix(persistence): separate render metadata snapshot from structural document boxes` (`8cf644f`) · `PendingInk.boxRenderMetadata` separado de `document.boxes` mediante `BoxRegistry.exportAllBoxMetadata()`. | 626/626 pruebas, build `70d9878ea0ac`. Trazos huérfanos `space:legacy` no bloquean el guardado; cajas reales eliminadas siguen disparando `InkConflictError`; cajas vacías en Markdown conservan metadatos de `BoxRegistry` incluso tras destruir el registro antes de `flush()`. |
| [x] 3D.13 | Multi-vista simultáneo (`feat(workspace): render ink simultaneously across open Markdown views and PDF splits`) + cierre documental definitivo. | 626/626 pruebas, 0 ciclos estáticos, build reproducible `577f7ad08131` (2 builds consecutivas con SHA-256 idéntico) y `TABLET_TESTS.md` actualizado. |

## Verificación y registro por hito

1. Registrar el caso de regresión dirigido. Ejecutar `npm.cmd test`, `npm.cmd run build` y `node scripts/audit-architecture.mjs --graphify`. Exigir cero ciclos estáticos de ejecución. Repetir el benchmark cuando cambie una ruta de dibujo o serialización.
2. En cada commit incluir pruebas, marcar la fila correspondiente y registrar build, resultados, limitaciones y cambios de contratos. Actualizar el [plan general](../planning/IMPLEMENTATION_PLAN.md), [changelog](../releases/CHANGELOG.md) y [protocolo de tablet](../releases/TABLET_TESTS.md) según corresponda.
3. Al cerrar cada bloque ejecutar `graphify extract . --code-only --exclude main.js --out .` y `graphify cluster-only . --no-label`. Comparar con el grafo ampliado de 3C por separado del grafo de src. Revisar dependencias nuevas y que el serializador carezca de conexiones directas al registro, al DOM y a la cola. Verificar dos builds reproducibles y anotar el identificador físico.

## Pruebas manuales previstas para el usuario

- [ ] Con copias de prueba abrir A y B con una caja de igual ID en paneles divididos. Cambiar altura, fondo, ajuste y cuadrícula en A. B conserva sus valores en edición, lectura y tras reiniciar.
- [ ] Abrir A dos veces. Redimensionar, entrar y salir de Focus y cerrar una vista. La restante sigue recibiendo un cambio por acción.
- [ ] Con PC y tablet alternar A → B → A durante reconexión, renombrar y reabrir. Confirmar destinos de SVG, tinta y metadatos sin mezclas ni archivos recreados con el nombre anterior.
- [ ] Comparar vistas previas claras y oscuras, formas y resaltador antes y después. Registrar build, orientación y evidencia de cualquier fallo. Si se ejecuta 3D.6, repetir ajustes con y sin nota activa.
