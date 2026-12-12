# Roadmap · Apolo Canvas

Corte del 12 de diciembre de 2026. El [plan de implementación](IMPLEMENTATION_PLAN.md) detalla las tareas y criterios de aceptación. El [registro de cambios](../releases/CHANGELOG.md) recoge lo entregado.

## Cierre de la integración de zoom y Focus

| Hito | Estado | Evidencia o siguiente acción |
|---|---|---|
| 4 · Zoom y Focus | Cerrado funcionalmente | [Comportamiento y comprobaciones](../architecture/PLAN_FOCUS.md) |
| 5.1 · Limpieza | Completado | `a942475`, 487 pruebas y build local |
| 5.2 · Documentación | Completado | [Uso y recuperación](../../README.md), [arquitectura](../architecture/ARCHITECTURE.md), cambios y planes consolidados |
| 5.3 · Validación | Completado | [Informe de validación](../releases/VALIDATION.md) · 488 pruebas, compilación reproducible y comprobación de Focus en tablet. |
| 5.4 · Git | Completado | [PR #10](https://github.com/4-LESS/ApoloCanvas/pull/10) de feat/zoom-pan en main y etiqueta [v0.2.0](https://github.com/4-LESS/ApoloCanvas/tree/v0.2.0). |

**Revisión de ramas.** main ya contenía bug/sync-without-shizuku y feat/apnote-satellite-bundle. La integración incorpora el trabajo adaptado de zoom desde feat/zoom-pan. Se conservan aparte feat/smooth-zoom-pan como referencia histórica y feat/spen-shizuku-bridge como experimento.

## Madurez hacia 1.0

Las fases de madurez tienen numeración independiente. El cierre funcional de Focus no implica que exista una versión estable publicada.

| Fase | Situación actual | Condición para avanzar |
|---|---|---|
| 1 · Integridad | Cerrada en main, 4d6211f. | Mantener las pruebas de recuperación, sincronización y edición entre vistas. |
| 2.1–2.2 · Diagnóstico | HUD y tres escenas implementados. [Primeros resultados](../releases/VALIDATION.md#primera-medición-en-tablet) recibidos. | Hay datos para iniciar el perfilado. Falta repetir las escenas para comparar. |
| **2.3 · Rendimiento y refactorización selectiva** | 2.3.1 implementada en v0.2.1. [Perfilado inicial](../releases/VALIDATION.md#perfilado-interno) de guardados. | Localizar los bloqueos y comprobar cada cambio en la misma escena. |
| 2.4 · Interacciones | Pendiente. | Afinar palma, gestos, teclado, rotación, menús y barra. |
| 2.5 · Uso diario | Pendiente. | Clase de dos horas, suspensión, reanudación y sincronización tablet → PC → tablet. |
| 3 · Arquitectura | Extracciones parciales desde 2.3. | Completar cámara, sesión de Focus, entrada, renderizador, documento, editor y CSS por componentes. |
| 4 · Versión estable | Documentación y scripts locales disponibles. | Automatizar validación, comprobar restauración y cumplir los criterios de 1.0. |

### Qué se adelanta a 2.3

| Hito | Entrega | Relación con la fase 3 |
|---|---|---|
| 2.3.1 · Implementado | Medir el coste de pintar, actualizar el índice, guardar, registrar historial y entrar o salir de Focus. | Identificar qué trabajo bloquea la interacción. |
| 2.3.2 | Separar la caché de trazos, medir sus bytes y probar un límite con descarte por uso reciente. | Parte de 3.4, renderizado. |
| 2.3.3 | Identificar cambios por revisión y escribir únicamente los recursos afectados. | Parte de 3.5, documento y persistencia. |
| 2.3.4 | Reutilizar el registro de cambios para deshacer y rehacer operaciones. | Parte de 3.5, historial. |
| 2.3.5 | Aislar el trabajo visual de la caja activa y la recomposición al salir. | Parte de 3.2 y 3.4, Focus y renderizado. |
| 2.3.6 | Comparar las tres escenas y comprobar la integridad de la tinta. | Establecer la referencia para las extracciones posteriores. |

**Orden propuesto tras medir la S10.** Adelantar de 2.3.5 la actualización incremental del índice al terminar trazos simples. Después abordar 2.3.3 (copias y SVG), 2.3.2 (caché), el resto de 2.3.5 (Focus) y 2.3.4 (historial). Mantener 2.3.6 como comparación final. Si una extracción carece de beneficio medible, se mantiene en fase 3.

**Tailscale.** Tras 2.3.4 se propone probar [tinta remota en memoria](../architecture/LIVE_SYNC.md) en paralelo a Focus. La edición compartida depende de la sesión y del adaptador del editor en fase 3. El experimento es opcional para 1.0.
