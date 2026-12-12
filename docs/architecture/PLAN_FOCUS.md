# Focus · Comportamiento y validación

La implementación funcional está cerrada. Este documento consolida las cuatro entregas del 11 de diciembre. El diseño inicial y el registro completo siguen disponibles con `git show 33c8d8f:PLAN_FOCUS.md`. Ver también [arquitectura](ARCHITECTURE.md) y [roadmap](../planning/ROADMAP.md).

## Decisiones vigentes

| Entrega | Resultado |
|---|---|
| 1 · Superficie propia | `7177bee`, `5f1d19b` y `9bd523f` trasladan la capa de tinta a un papel dedicado. La misma barra se mueve al borde equivalente. La sesión recuerda la cámara de cada caja y acota la edición y el historial. |
| 2 · Espacio de escritura | `87b32ac` y `bf93809` reservan espacio vertical, recuperan los ajustes de página y permiten interrumpir el zoom con el lápiz. El espacio adicional es temporal. La altura se guarda al crecer la tinta más allá de la caja o por ajuste explícito. |
| 3 · Controles | `71cc82b` y `b6ff53e` dejan el ancho a la columna. En la nota queda el tirador inferior. Entrada y salida comparten la esquina izquierda y el menú conserva la derecha. Los controles de 44 × 44 px permanecen fuera de la transformación del papel. |
| 4 · Cámara y retorno | `bbf98fd` abre inicialmente al 90 %, admite del 50 % al 400 % y conserva el ajuste al ancho al 100 %. El editor se recompone antes del fundido de salida. En movimiento reducido se omiten las copias de transición. |

La primera prueba en Galaxy Tab confirmó buenas sensaciones de escritura, tamaño y barra compartida. El rechazo de palma y la suavidad de las transiciones motivaron ajustes. El cierre funcional recoge esa evaluación general. La [validación 5.3](../releases/VALIDATION.md) comprobó la navegación y el retorno en horizontal. Las casillas cubren escenarios más amplios que siguen pendientes de completar.

## Prueba de regresión en Galaxy Tab

Preparar una nota de prueba con tinta libre, resaltador, dos cajas y texto intermedio. Registrar commit, orientación y versión de Obsidian al anotar resultados.

- [ ] Colocar la barra vertical sobre la sidebar izquierda. Abrir una caja nueva. Verificar el 90 %, el acento completo, una sola barra en el borde y la misma herramienta. Repetir a la derecha y en horizontal.
- [ ] Alejar al 50 %, desplazar y ampliar al 200 % y al 400 %. Comprobar que los márgenes no admiten tinta y que los dos iconos superiores siguen al alcance. Abrir el menú y cambiar papel y acento.
- [ ] Interrumpir una animación con el lápiz, apoyar la palma y continuar escribiendo. Comprobar que la tinta sigue la punta y que la palma no inicia un pellizco.
- [ ] Salir sin añadir tinta y comparar la altura. Volver a abrir, escribir cerca del borde inferior y comprobar que solo el crecimiento necesario desplaza el contenido siguiente.
- [ ] Borrar, seleccionar y deshacer dentro de Focus. Verificar que la otra caja y los trazos libres conservan su contenido.
- [ ] Salir con el icono y con Escape. Comprobar continuidad de tinta y resaltador, scroll, zoom de nota, herramienta, barra y modo de entrada. Repetir con movimiento reducido y con teclado virtual.
- [ ] Reabrir la caja durante la misma sesión y comprobar que vuelve a la cámara recordada. Guardar y reabrir la nota desde disco para verificar ambas cajas y las anotaciones externas.

## Referencias de diseño

[Ink](https://github.com/daledesilva/obsidian_ink) inspiró el flujo de escritura por bloques y [Handwriting](https://github.com/ellimist-afk/handwriting) la anotación inmediata sobre Markdown. La prioridad es conservar la continuidad del lápiz y los controles al cambiar de superficie.
