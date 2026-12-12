# Apolo Canvas · Enfoque de escritura

Plan de implementación para `feat/zoom-pan` · 11 de diciembre de 2026

## Cuarta entrega · Zoom inicial y continuidad de la tinta

- Cada caja nueva abre al 90 %. Al regresar se recupera la cámara de esa caja. Ajustar al ancho sigue llevando al 100 %.
- Durante la entrada se conserva una copia de las capas visibles de tinta y resaltador de la nota. Cambiar de superficie conserva la caché de trazos compatibles.
- Al salir se congela la imagen de Focus y se pinta la nota antes del fundido. El editor vuelve a componer la zona visible porque el encuadre de Focus puede omitir trazos y el crecimiento de la caja puede desplazar los siguientes bloques. Con movimiento reducido se omiten las copias.
- Verificación local de bbf98fd completada con build y 487 pruebas. En tablet queda comprobar la salida con tinta fuera de la caja, resaltadores, zoom superior al 100 % y crecimiento de la página. Vigilar parpadeos y demora al tocar salir.

## Tercera entrega · Controles del canvas

- `71cc82b` deja el ancho a cargo de la columna de la nota. El tirador inferior conserva el ajuste vertical.
- `b6ff53e` sitúa el acceso a Focus arriba a la izquierda. Las esquinas del icono apuntan hacia fuera para entrar y hacia dentro para salir. Los tres puntos se mantienen arriba a la derecha. Ambos botones tienen un área táctil de 44 × 44 px y nombres accesibles.
- En Focus los controles se anclan a las esquinas del área de escritura, independientemente del zoom. Para comprobarlo en la tablet, abrir una caja, alejar al 50 %, ampliar al 200 %, desplazar el papel y abrir los tres puntos. Comprobar que se puede salir desde la izquierda sin buscar una acción en el menú.
- Compilación de producción correcta. Pasaron 486 pruebas en 92 suites. Pendiente de comprobar en la tablet esta distribución.

## Segunda entrega · Ajustes tras la primera prueba en tablet

La primera versión se probó en la Galaxy Tab. El usuario valoró el tamaño inicial, el S-Pen y la barra compartida. Se mantuvieron esos comportamientos. Esta revisión se compiló y verificó con 485 pruebas automatizadas en 92 suites. Queda pendiente probar los cambios nuevos en el dispositivo.

| Commit | Cambios |
| --- | --- |
| `87b32ac` | Papel temporal con espacio anticipado, opciones de página, acento, zoom local del 50 al 400 % y rechazo de contactos de palma |
| `bf93809` | Entrada de 380 ms, regreso de 250 ms, zoom por botones de 190 ms y pruebas de interrupción con lápiz |

### Uso y decisiones

- El icono de tres puntos abre el menú de la caja dentro de Focus. Permite cambiar el rayado, densidad, fondo y acento, ajustar altura y limpiar trazos. Se omiten expandir y eliminar la caja. Ajustar altura es una orden explícita que redimensiona la caja aunque no se haya añadido tinta.
- Al 100 %, el papel aprovecha el ancho de escritura y reserva como mínimo un cuarto de pantalla adicional en altura, hasta el límite de 3000 px lógicos. Al acercarse al final se añade espacio para seguir desplazándose sin mover el papel bajo la punta. El avance de la cámara sigue siendo manual.
- El tamaño temporal no se guarda. Los trazos siguen guardándose durante la edición. Al salir, si la tinta final sobrepasa tanto la altura de la caja como el límite inferior de tinta registrado al entrar, se guarda la altura necesaria con 24 px de margen. Deshacer o borrar la extensión antes de salir evita ese crecimiento. Un cierre abrupto del proceso antes de salir puede dejar pendiente el ajuste de altura.
- Por debajo del 100 %, la hoja se centra horizontalmente. Los márgenes quedan fuera del área de tinta. La escala mínima del editor sigue siendo 100 %.
- El icono de salida y **Esc** activan el regreso animado. El desmontaje del plugin y los cambios externos usan salida inmediata. El movimiento reducido omite las animaciones. Un nuevo trazo interrumpe el zoom por botones.
- En Focus se descartan los contactos táctiles de al menos 42 px CSS en ambos ejes y los que coinciden con el bloqueo del lápiz. Al detectar el lápiz se cancela la navegación táctil en curso. El umbral es provisional y depende de los datos que entregue la tablet.

### Recorrido de validación en la Galaxy Tab

1. Abrir una caja corta, cambiar el acento y el rayado, alejar al 50 %, volver al 100 % y salir. Comprobar ajustes y altura original.
2. Escribir al pie de la pantalla, desplazar con un dedo y continuar. Deshacer todo lo añadido y salir. Repetir conservando el último renglón. Solo la segunda salida debería ampliar la caja.
3. Alternar pinza y escritura con la palma apoyada. Probar también apoyar el lápiz durante un cambio de zoom por botón y verificar que la punta y la tinta siguen alineadas.

## Primera entrega funcional · 11 de diciembre de 2026

**Disponible en la rama de trabajo.** La versión compilada permite editar en Focus. Se combinaron la prueba visual y la escritura real en la primera entrega. Las secciones de diseño más abajo describen también los objetivos pendientes.

### Registro de hitos

| Commit | Resultado |
| --- | --- |
| `41a4b4e` | Plan y comportamiento de la barra compartida |
| `7177bee` | Proyección al ancho y cambio del área de anclaje de la misma barra |
| `5f1d19b` | Papel independiente de CodeMirror, entrada directa, escritura, borrado, historial de sesión y regreso |
| `9bd523f` | Memoria de encuadre por caja, tratamiento de cambios de tamaño, navegación táctil y retorno al modo de entrada anterior |

### Prueba rápida en la tablet

1. Recarga el plugin. En Live Preview, usa una nota de prueba con dos cajas, una flecha libre, la barra lateral abierta y la barra de dibujo vertical a la izquierda.
2. Pulsa el icono superior izquierdo de la primera caja. La hoja se ajusta al ancho disponible y la barra se desliza hasta el borde izquierdo.
3. Traza una diagonal que cruce dos intersecciones de la cuadrícula. Amplía con dos dedos, desplaza con uno, borra la línea y pulsa **Deshacer**. Comprueba que la punta coincide con el trazo en el centro y en las esquinas.
4. Arrastra el agarre de la barra hasta la zona magnética central del borde derecho. Pulsa el icono superior izquierdo o **Esc**. Comprueba el anclaje derecho, el párrafo visible, el zoom de la nota, la flecha y la segunda caja.
5. Entra en la segunda caja y vuelve a la primera. La primera conserva su propio encuadre mientras la nota sigue montada. Para recuperar el ancho inicial, usa **Ajustar** al ampliar o toca con dos dedos.
6. Cierra y reabre la nota. Verifica que persiste la tinta. La memoria de cámara se mantiene en el controlador y se descarta al cambiar de documento o recibir una recarga externa.

### Implementación y verificación

- `src/ui/FocusView.ts` crea una superficie temporal fuera del editor. `CanvasController` traslada las tres capas de tinta existentes, conserva el mismo documento y devuelve las capas al cerrar. Se retiró la cuarta superficie y el modo anterior que modificaba los estilos de CodeMirror.
- `Toolbar.setFocusBounds()` cambia el rectángulo de anclaje sin crear otra instancia. El desplazamiento automático mantiene la preferencia. El arrastre manual la actualiza. Teclado e inserción de cajas quedan deshabilitados durante la sesión.
- `npm.cmd run build` y `npm.cmd test` pasaron con Node 24.15.0. Se ejecutaron 480 pruebas en 92 suites. Para repetir las pruebas específicas, ejecutar `node --test tests/FocusSurface.test.ts tests/FocusedZoom.test.ts`.
- En una página temporal con el controlador y CSS reales, dos cajas y servicios simulados, se comprobó con ratón la entrada directa y por menú, el trazo, el borrado, deshacer, el cambio de borde y el regreso. El zoom pasó de 125 % en la caja a 100 % en la nota y de nuevo a 125 % al reabrirla.

### Pendiente de validar o refinar

- Comprobar en Obsidian y Galaxy Tab el S-Pen físico, la palma, la latencia, el gesto Atrás del sistema, rotación real, persistencia en disco y sincronización externa. La prueba del navegador no escribió en la bóveda.
- La salida usa el icono de contraer o **Esc** y restaura el desplazamiento en píxeles. Siguen pendientes el anclaje al párrafo si cambia la distribución y la opción de ver completo un diagrama alto.
- La sesión limita el historial al trabajo realizado desde la entrada. Una recarga externa aceptada cierra Focus. Falta validar conflictos y fallos de guardado en el dispositivo.
- Se mantiene el límite de 3000 px de alto. Quedan por probar en sesiones largas la ampliación del papel, figuras, conectores, lazo y rendimiento. El modo de lectura conserva la vista previa.

## La experiencia que queremos probar

Estás en clase. Anotas una flecha sobre un párrafo, bajas hasta un ejercicio y tocas **Enfocar** en su caja. La hoja se expande desde ese lugar hasta ocupar el ancho útil de la tablet. Puedes escribir la siguiente línea inmediatamente. Al volver, ves el ejercicio resuelto en la misma caja y la flecha sigue donde estaba. Durante todo el recorrido conservas el lápiz, el color y los favoritos.

La prueba decisiva es poder hacer ese recorrido sin ajustar el zoom de la nota, buscar de nuevo el párrafo ni confirmar un guardado.

| Dónde estás | Qué se mueve con los dedos | Dónde escribe el lápiz |
| --- | --- | --- |
| Nota abierta | La nota, con su zoom general actual | Tinta libre o caja bajo la punta, según las reglas actuales |
| Caja enfocada | Solo la hoja enfocada | Exclusivamente en la caja elegida |

El enfoque es una acción explícita. Escribir dentro de una caja pequeña sigue siendo posible directamente en la nota. La primera versión prioriza Galaxy Tab en horizontal, S-Pen y Live Preview. Se mantiene la lectura sin edición.

## Diseño de la hoja

~~~text
┌──────────────────────────────────────────────────────────────┐
│                                                              │
│         ┌────────────────────────────────────────────────┐   │
│  ╭───╮  │  ⛶                                          ⋯  │   │
│  │ ⋮ │  │   La misma tinta, el mismo fondo y la misma    │   │
│  │ ✎ │  │   cuadrícula que en la caja de la nota.        │   │
│  │ ◇ │  │                                                │   │
│  │ ↶ │  │   Espacio de escritura hasta el borde inferior.│   │
│  │ ↷ │  │                                                │   │
│  ╰───╯  └────────────────────────────────────────────────┘   │
│                                         [ Ajustar al ancho ] │
└──────────────────────────────────────────────────────────────┘
~~~

- **Entrada de un toque.** Usar la esquina superior izquierda para entrar y salir y la superior derecha para las opciones. Reservar un área táctil de 44–48 px y excluirla del inicio de trazos.
- **Continuidad visual.** Usar el rectángulo de la caja como origen de una transición breve hacia la hoja. Preparar primero el dibujo nítido. La transición se puede interrumpir al apoyar el lápiz y se omite con movimiento reducido. No mantener el texto difuminado alrededor del papel.
- **Escala inicial.** Ajustar al ancho disponible descontando controles y márgenes. Una caja alta abre por arriba y permite bajar. Una caja corta conserva su proporción y queda cerca de la parte superior. Evitar estirarla o guardar una altura nueva por el mero hecho de abrirla. Ofrecer *Ver completo* para diagramas.
- **Continuar escribiendo.** Durante la sesión de la nota, recordar por caja la última zona visible y la escala relativa al ancho. Al volver, recuperar ese punto si sigue siendo válido. En rotación, conservar el punto central sobre el papel. Este estado es local y efímero.
- **Una sola barra móvil.** El dibujo muestra el caso de la barra vertical a la izquierda. Conservar la misma instancia, nodo, herramientas, orden, selección y favoritos en ambos contextos. Si una acción de la nota no está disponible, deshabilitarla en su lugar. Salir de Focus y Ajustar al ancho son controles de la vista, separados de la barra y fuera de su recorrido.
- **Salida deliberada.** Icono de contraer, Escape y el gesto Atrás de Android cuando pueda capturarse de forma fiable. Tocar un margen no cierra la hoja. Una pulsación en el icono basta. Si había una herramienta distinta al salir, conservar la última elegida.

### Cómo viaja la barra con la hoja

La referencia es el borde elegido por el usuario. La posición en píxeles se calcula sobre el área útil de la vista activa, con independencia de la escala y el desplazamiento del papel.

| Posición en la nota | Al entrar en Focus | Al regresar |
| --- | --- | --- |
| Izquierda vertical, junto a la barra lateral | Se desliza al borde izquierdo de la pantalla útil, centrada verticalmente | Vuelve junto al borde izquierdo actual del editor |
| Derecha vertical | Se desliza al borde derecho útil | Regresa al borde derecho del editor |
| Superior o inferior horizontal | Conserva el borde y se centra en el ancho disponible | Se centra en el ancho del editor |

1. Mantener la barra montada en la raíz de interfaz compartida, por encima de ambas vistas. Animar la hoja por separado para que la barra mantenga su tamaño y responda al tacto.
2. Al cambiar de vista, medir la posición visible y calcular el destino en el nuevo rectángulo útil. Usar el deslizamiento actual de 240 ms, sincronizado con la expansión o el regreso. Si el destino coincide, dejarla quieta. Respetar movimiento reducido.
3. Conservar el agarre, el ajuste magnético a los bordes y el cambio de orientación por arrastre. Si el usuario toma la barra en tránsito, continuar desde su posición visible. Si la arrastra a otro borde en Focus, usar esa nueva preferencia también al volver. El traslado automático nunca modifica la preferencia.
4. Recalcular el destino si cambia la orientación, el teclado o el espacio disponible. Al salir, medir el editor de nuevo por si cambió la barra lateral. Mantener los menús anclados a la posición real de sus botones. El zoom y el desplazamiento del papel dejan la barra en su sitio.

**Implementación en `src/ui/Toolbar.ts`.** Hacer que `getEditingBounds()` y los márgenes de `getSlotCoordinates()` usen el área segura de Focus durante la sesión. Reutilizar `options.slot`, `recalculateLayout()` y la transición de `updatePosition()`. Aplicar los mismos límites a las zonas magnéticas y al arrastre. Reservar `onSlotChange` para cambios intencionales. Retirar la regla de `styles.css` que fuerza `.apolo-ui.apolo-native-focus .apolo-canvas-toolbar` al centro inferior. Evitar que Focus cree otra barra o mueva su nodo a un contenedor transformado.

### Gestos propuestos

| Acción | Comportamiento en enfoque |
| --- | --- |
| S-Pen | Escribir, seleccionar o borrar con la herramienta activa. Ignorar navegación táctil durante el trazo y conservar el rechazo de palma. |
| Un dedo | Desplazar la hoja. Al estar ajustada al ancho, priorizar el eje vertical. Evitar que la hoja se pierda fuera de pantalla. |
| Dos dedos | Hacer zoom y desplazar a la vez. El punto de la hoja bajo los dedos sigue bajo los dedos. Mantener la escala inicial de cada gesto como referencia. |
| Toque de dos dedos | Recuperar el ancho cómodo cerca de la línea actual. El botón de ajuste ofrece la misma acción visible. |
| Ctrl/Cmd + rueda | Ampliar alrededor del cursor en escritorio. La rueda simple desplaza la hoja. |
| Llegar al borde inferior | Ampliar el papel al escribir cerca del final, sin cambiar de escala ni centrar de nuevo. Al llegar al límite actual de 3000, indicarlo antes de recortar tinta. |

Las medidas y los gestos son valores iniciales para probar en la tablet. No añadir una pantalla de ajustes para decidirlos de antemano.

## Decisión técnica

En el estado de partida, `CanvasController.openBoxFullscreen()` cambia la posición del contenedor de CodeMirror y `applyFocusedBoxCamera()` transforma el elemento de la caja. La tinta enfocada se dibuja en una cuarta superficie del editor. Varias rutas de entrada, crecimiento y renderizado aún consultan el desplazamiento, los límites y la geometría de la nota. Esto explica por qué cambiar solamente el cálculo del zoom deja dependencias con el editor.

Crear una vista de escritura temporal en la ventana activa de Obsidian, fuera del contenedor desplazable de CodeMirror. La nota permanece montada, con su navegación suspendida. La vista ocupa el espacio útil de la aplicación sin modificar las barras globales de Obsidian ni las dimensiones de la nota. La caja original permanece anclada en Markdown. Para el usuario la caja se acerca, para el programa cambia la superficie sobre la que se edita el mismo contenido.

~~~text
            PageDocument · historial · persistencia V2
                              │
                  Motor y herramientas comunes
                              │
                Una superficie recibe la entrada
                    ╱                      ╲
          Nota y tinta libre            Hoja enfocada
          CodeMirror + zoom             boxId + cámara local
~~~

| Pieza propuesta | Responsabilidad | Punto de integración actual |
| --- | --- | --- |
| `FocusSession` | Abrir, suspender la entrada de la nota, recordar el origen, cerrar una sola vez y liberar recursos | `CanvasController.ts`, `BoxMenu.ts`, eventos de ciclo de vida en `main.ts` |
| `FocusView` | Alojar papel, tinta y controles de navegación. Proporcionar el área útil a la barra compartida | `styles.css`, `Toolbar.ts` |
| `FocusCamera` | Encuadre por ancho, límites, transformación inversa, gestos y rotación | `ViewportMath.ts`, reutilizando `focusTransform` |
| Geometría y entrada compartidas | Resolver destino, límites, escala y conversión de coordenadas para la superficie activa | `CanvasController.ts`, entrada de lápiz, dibujo y selección |
| Documento e historial existentes | Aplicar cambios por identificador y guardar el documento completo con la cola actual | `PageDocument`, `BoxRegistry`, `PersistenceQueue.ts` |

### Reglas que evitan regresiones

1. **Un documento y un destino.** El enfoque conserva la identidad de la nota y de `space:<boxId>`. Filtrar por ese identificador tanto al dibujar como al buscar, borrar, seleccionar o mover. Nunca guardar una lista filtrada como si fuera la nota completa. No crear un segundo controlador con otra cola de guardado.
2. **Una transformación reversible.** Tanto `u` como `v` se normalizan por el ancho de referencia de la caja. Para un origen de papel en pantalla `(ox, oy)` y un ancho visible del papel completo `W`, usar `x = ox + u·W`, `y = oy + v·W`. La entrada usa la inversa. Aplicar densidad de píxeles solo al rasterizar. Resolver grosor, rejilla, ajuste y límites desde la misma geometría. Verificar también formas y trazos antiguos.
3. **Un propietario de la entrada.** Al entrar, finalizar la interacción previa, cancelar inercia, cerrar paneles y suspender gestos de la nota. La cámara local nunca escribe en el zoom global. Al salir, liberar capturas de puntero, eventos, animaciones y superficies incluso si el bloque desapareció.
4. **Historial predecible.** Al entrar, marcar el inicio de las operaciones de la sesión. Deshacer en enfoque se detiene antes de modificar contenido invisible. Al volver, las operaciones siguen disponibles en el historial normal. Abrir, ampliar y cerrar no añaden ediciones.
5. **Guardado continuo.** Usar el guardado normal al completar cada operación y pedir el vaciado al salir. Si falla, conservar los cambios recuperables e informar del error. Ante una recarga externa, volver a resolver el identificador. Si hay un trazo activo o cambios locales pendientes, aplazar la sustitución y evitar sobrescribir versiones distintas en silencio.
6. **Regreso estable.** Recordar zoom, desplazamiento, selección y un ancla de texto visible. Si cambió la altura de la caja o la orientación, priorizar el ancla visual. Devolver el foco sin abrir el teclado por accidente. Una salida por cambio de nota nunca debe desplazar la nueva nota.
7. **Coste acotado.** Crear superficies del tamaño de la ventana solo durante el enfoque. Suspender repintados de la nota oculta. Evitar consultas a CodeMirror por cada muestra del lápiz. Medir antes de añadir cachés. Retirar la cuarta superficie permanente cuando la nueva ruta esté validada.

## Orden de implementación

### 1. Probar la sensación de hoja en la tablet

- Conservar temporalmente la entrada actual como alternativa de desarrollo. Utilizar una nota de prueba con tinta libre, dos cajas, una corta y otra alta, y una figura junto al borde.
- Implementar entrada directa, vista de papel, fondo y cuadrícula, representación de tinta existente, ajuste al ancho, desplazamiento, pinza y regreso. Mantener esta primera prueba en solo lectura y señalarlo en pantalla.
- Probar desde esta fase la misma barra móvil en los cuatro bordes. Con la barra lateral abierta a la izquierda, entrar y salir, arrastrar a la derecha durante Focus y repetir con la barra lateral cerrada. Probar también invertir la transición a mitad del recorrido.
- Probar a 1× y 2× de zoom de la nota. Si se sigue viendo demasiado pequeña la caja, revisar el ancho útil y los controles antes de tocar el motor de tinta.

**Criterio de avance.** La misma caja abre con el mismo tamaño útil desde ambos niveles. Se puede recorrer la hoja sin mover la nota. Abrir y volver diez veces conserva el párrafo visible, sin cambios en Markdown, SVG ni historial. Comprobar que existe un único nodo de barra, idéntico al de entrada, que llega al borde elegido sin saltos, sigue siendo arrastrable y conserva la herramienta activa.

### 2. Completar una sesión real con lápiz y borrador

- Conectar entrada, presión, rechazo de palma, trazo activo y consolidado, borrado, deshacer y guardado. Mantener deshabilitadas las herramientas todavía sin adaptar.
- Validar con pruebas del controlador real la conversión de ida y vuelta, el confinamiento por identificador y el final de trazo al interrumpir la sesión.

**Criterio de avance.** Escribir una ecuación, ampliar un exponente, borrarlo, deshacer, salir y reabrir la nota. La tinta se mantiene en la misma posición relativa a la rejilla. La otra caja y la tinta libre permanecen intactas.

### 3. Completar la experiencia de apuntes

- Integrar marcador, formas, lazo, favoritos, ajustes de cuadrícula y crecimiento vertical. Mantener el tamaño del papel estable al navegar. Permitir crecimiento solo por acciones de edición.
- Añadir memoria local de encuadre, ajuste al ancho, vista completa, transición y tratamiento de rotación. Validar que la barra y los paneles permanecen accesibles.

**Criterio de avance.** Completar un ejercicio largo y un diagrama, cambiar de caja y volver sin perder el lugar. Los límites de selección y la tinta coinciden a distintas escalas.

### 4. Validar interrupciones y retirar el enfoque anterior

- Probar cambio de nota, suspensión, pérdida de captura del lápiz, sincronización durante edición, borrado externo de caja y desactivación del plugin. Simular un fallo de guardado.
- Comparar escritura libre antes y después en la misma nota. Medir tiempo al primer trazo, fluidez al ampliar y memoria tras veinte aperturas. Revisar que no se acumulen eventos o superficies.
- Ejecutar compilación y suite completa. Retirar la ruta que reposiciona CodeMirror y los estilos de desenfoque solo después de validar la tablet. Mantener el PR en borrador hasta entonces.

**Criterio de cierre.** Se puede alternar entre apuntes libres y ejercicios durante una clase sin reposicionar la nota, duplicar trazos ni dejar bloqueado el editor.

## Referencias y alcance

- [Ink · sesión de pantalla completa](https://github.com/daledesilva/obsidian_ink/blob/51ac0f53304f28db867d7e4b3a0b530d52db7739/docs/dedicated-view-fullscreen.md) inspira la entrada desde un bloque y el retorno a la nota. Apolo puede mantener el documento abierto y editar la caja por identificador.
- [Handwriting · escritura sobre Markdown](https://github.com/ellimist-afk/handwriting) sirve de referencia para conservar el flujo de anotación inmediata.
- La primera entrega no requiere cambiar el formato V2, migrar notas, volver a introducir Shizuku, crear un lienzo infinito ni rediseñar la barra completa.
