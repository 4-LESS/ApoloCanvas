# Roadmap · Apolo Canvas

Corte del 12 de diciembre de 2026. El [plan de implementación](IMPLEMENTATION_PLAN.md) detalla las tareas y criterios de aceptación. El [registro de cambios](CHANGELOG.md) recoge lo entregado.

## Cierre de la integración de zoom y Focus

| Hito | Estado | Evidencia o siguiente acción |
|---|---|---|
| 4 · Zoom y Focus | Cerrado funcionalmente | [Comportamiento y comprobaciones](PLAN_FOCUS.md) |
| 5.1 · Limpieza | Completado | `a942475`, 487 pruebas y build local |
| 5.2 · Documentación | Completado | [Uso y recuperación](README.md), [arquitectura](ARCHITECTURE.md), cambios y planes consolidados |
| 5.3 · Validación | Completado | [Informe de validación](VALIDATION.md) · 488 pruebas, compilación reproducible y comprobación de Focus en tablet. |
| 5.4 · Git | Completado | [PR #10](https://github.com/4-LESS/ApoloCanvas/pull/10) de feat/zoom-pan en main y etiqueta [v0.2.0](https://github.com/4-LESS/ApoloCanvas/tree/v0.2.0). |

**Revisión de ramas.** main ya contenía bug/sync-without-shizuku y feat/apnote-satellite-bundle. La integración incorpora el trabajo adaptado de zoom desde feat/zoom-pan. Se conservan aparte feat/smooth-zoom-pan como referencia histórica y feat/spen-shizuku-bridge como experimento.

## Madurez hacia 1.0

Las fases de madurez tienen numeración independiente. El cierre funcional de Focus no implica que exista una versión estable publicada.

| Fase | Situación actual | Condición para avanzar |
|---|---|---|
| 1 · Integridad | Zoom y Focus tienen pruebas. Persiste el riesgo de reemplazar un guardado pendiente. | Aislar documentos y recuperar fallos. Comprobar diez notas alternadas y reapertura desde disco. |
| 2 · Galaxy Tab | Validación manual parcial. Sin línea base de rendimiento. | Medir escritura y gestos, probar teclado, rotación, palma, clases largas y sincronización de ida y vuelta. |
| 3 · Arquitectura | Matemáticas y vista de Focus separadas. El controlador aún concentra la coordinación y el dibujo. | Extraer cámara, sesión Focus, entrada, renderizado, historial y editor por etapas. Modularizar CSS y repetir las mediciones. |
| 4 · Versión estable | Documentación inicial y scripts locales disponibles. | Automatizar validación, ensayar restauración, revisar diagnósticos y cumplir los criterios de 1.0. |

**Primera tarea técnica sugerida tras la integración.** Reproducir en una prueba el orden A1, B1, A2 con la primera escritura bloqueada. Verificar que los cambios de ambas notas sobreviven a la reapertura. Refinar en paralelo una interacción de tablet por iteración y conservar su prueba de regresión.
