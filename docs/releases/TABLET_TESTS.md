# Galaxy Tab · Diagnóstico y escenas

## Canvas y Sync · Validación pendiente en Galaxy Tab S10

En PC y tablet comprobar las dos builds desde los comandos de diagnóstico. Apolo Canvas 0.3.0 · 23598cb77318 y Apolo Live Sync 0.1.0 · 4ac661b6c6be. Actualizar ambos dispositivos juntos. Las sesiones usan la ruta relativa de la nota, incluidas mayúsculas. Para cambios de nombre esperar a que se replique la ruta antes de comparar equipos.

| Estado | Acción en copias de prueba | Resultado esperado |
|---|---|---|
| [ ] | Abrir Canvas con Sync apagado y alternar rápidamente dos paneles de la misma nota. Trazar en ambos, deshacer, rehacer, cerrar un panel y reiniciar. | Los dos trazos se conservan y el historial refleja el orden de edición. Zoom, Focus y selección son locales. |
| [ ] | Guardar una caja vacía con altura y tema personalizados. En una copia desechable con checkpoint pendiente probar Recuperación de tinta. | Al restaurar a original o copia conserva el fondo y la altura. |
| [ ] | Con Canvas apagado probar Markdown en ambos equipos. Encender Canvas solo en uno y después en el otro. Repetir en orden inverso. | Markdown converge y los dos dispositivos reconocen la misma sala. |
| [ ] | Cambiar el escritor, dibujar y modificar cajas de igual ID en A → B → A con reconexión. | No hay tinta cruzada. Un único escritor por sala. |
| [ ] | Cancelar durante descubrimiento. Después desactivar Sync en sesión y editar localmente desde un equipo. | No se reactiva la conexión cancelada. Al reabrir se conservan texto y tinta. |

Registrar ambas builds, dispositivos, orden de activación, RTT, escritor y resultados. Omitir claves y enlaces de invitación. La prueba automatizada usa dos clientes en el mismo PC. Quedan abiertas las pruebas de red real, S-Pen y ciclo de vida de Android.

## Fase 3D · Regresión en Galaxy Tab S10

Recarga el plugin y ejecuta **Diagnóstico · Verificar build instalada**. El objetivo actual es **0.3.0 · 3.7.0 · 23598cb77318**. Usa copias de prueba y conserva el informe del HUD antes de cambiar de vista. Ejecuta también las escenas de 3C y 3B con esta build. La build anterior de 3C (`4467404ac803`) sirve como referencia si necesitas comparar regresiones.

| Estado | Acción | Resultado esperado |
|---|---|---|
| [ ] | Con copias de prueba abre dos notas A y B con una caja de igual `boxId` en paneles divididos. Cambia altura, fondo, ajuste y cuadrícula en A. | Ambas notas muestran su tinta a la vez; solo la nota activa muestra la barra flotante; B conserva sus valores en edición, modo lectura y tras reiniciar Obsidian. |
| [ ] | Abre una nota Markdown con tinta junto a un PDF en panel dividido o ventana separada y enfoca el PDF. | La tinta de la nota Markdown permanece visible mientras interactúas con el PDF; los atajos (`Ctrl+Z`, teclado) sobre el PDF no afectan a la nota. |
| [ ] | Abre la nota A en dos vistas divididas. Redimensiona, entra y sal de Focus y cierra una de las vistas. | Ambas vistas comparten cambios mientras están abiertas; al cerrar una, la restante sigue recibiendo exactamente un cambio por acción. |
| [ ] | Con PC y tablet enlazados por Live Sync, alterna A → B → A durante reconexión, renombra A con cambios pendientes y reabre ambas notas. | Los SVGs, tinta y metadatos se persisten en el destino renombrado sin mezclas ni archivos recreados con el nombre anterior. |
| [ ] | Compara vistas previas SVG en tema claro y oscuro, trazos de presión variable, formas con relleno y resaltador. Abre Ajustes con y sin nota activa. | Las vistas previas coinciden al cambiar tema o editar trazos; los ajustes persisten perfiles, paletas y tema sin errores con o sin editor abierto. |

Anota por fila el resultado, nota, build (`23598cb77318`), orientación, frecuencia, captura o vídeo si falla y p95 de `penMove`, `penUp` y `paint`.

## Fase 3C · Escenas heredadas (ejecutar sobre build `23598cb77318`)

Escenas de [PHASE_3C_PLAN.md](../architecture/PHASE_3C_PLAN.md) (build histórica de referencia: `4467404ac803`). Usa copias de prueba y conserva el informe del HUD antes de cambiar de vista.

| Estado | Acción | Resultado esperado |
|---|---|---|
| [ ] | Abre dos notas, dibuja en una, deshaz y cambia a lectura. Cierra la vista y vuelve a abrirla. | Cada barra conserva su propio historial. Un gesto genera una acción, incluso tras reabrir. |
| [ ] | Alterna punta, palma, dos dedos, segmentos y botón lateral. Entra y sal de Focus con el HUD activo y después apagado. | Sin saltos, predicción residual ni desplazamientos dobles. El trazo y el historial sobreviven al cambio de cámara. |
| [ ] | Inserta y redimensiona cajas entre texto y bloques de código. Con teclado mueve el cursor por arriba y por abajo. Alterna fuente, Live Preview y lectura. | Una caja por bloque, navegación sin atraparse, altura y texto externo conservados. Repetir tras cerrar y abrir la nota. |
| [ ] | Abre ajustes con una nota activa y sin editor. Crea, cambia, renombra y elimina perfiles de prueba. Reinicia Obsidian. | Mismo estado en ajustes, barra y estuche, sin duplicados ni pérdida de favoritos. |
| [ ] | Reabre cada panel diez veces. Cambia grosor, presión, opacidad, relleno, forma, borrador y lazo. Arrastra la barra a los cuatro bordes, rota y alterna el tema. | Sin controles huérfanos. Cada toque se procesa una vez. La barra queda visible y mantiene el anclaje. |
| [ ] | En PC y tablet enlazados, cambia A → B → A antes de que termine la conexión. Interrumpe la red, reconecta y cambia el escritor. Desactiva el plugin durante un enlace y vuelve a cargarlo. | La sala sigue la nota activa. No se mezcla tinta ni Markdown. El guardado vuelve a funcionar al salir y no quedan sesiones duplicadas. |

Anota por fila el resultado, nota, build, orientación, frecuencia, vídeo o captura si falla y p95 de penMove, penUp y paint. Para las migraciones utiliza únicamente un vault desechable con copia previa.

## Fase 3B · Escenas de referencia

Usa una copia de las notas de prueba. Recarga el plugin y ejecuta **Diagnóstico · Verificar build instalada**. Para esta pasada corresponde **0.3.0 · 3.7.0 · 7663c399470c**. Los identificadores en las secciones históricas pertenecen a pruebas anteriores. Copia el informe del HUD antes de cambiar de vista.

| Estado | Recorrido | Qué comprobar |
|---|---|---|
| [ ] | En cada una de las tres notas de Preparación, repite tres veces escritura rápida, presión variable, resaltador, reposo para reconocer formas y borrado con botón lateral. Apoya la palma y alterna dos dedos y lápiz. | Sin cortes, trazos fantasma, zoom involuntario ni bloqueo al levantar la punta. La vista previa desaparece al cancelar. |
| [ ] | Abre dos cajas alternativamente, desplaza y pellizca, dibuja cerca del borde inferior y vuelve al editor. Repite 30 entradas y salidas, incluida una con el HUD encendido y luego apagado. | Primera entrada al 90 %, cámara independiente por caja, tinta y fondo alineados, altura conservada, retorno al scroll original y una sola barra. |
| [ ] | Inserta una caja entre párrafos. Cambia su tamaño, añade texto encima y alterna edición y lectura. Rota la tablet y prueba ambos temas. | El bloque Markdown y el SVG mantienen posición, tamaño y contenido al reabrir. El teclado funciona con el lápiz deshabilitado. |
| [ ] | Cambia perfil, favorito, grosor, opacidad y cuadrícula desde la barra y el estuche. Cambia de nota y vuelve. | Ambas superficies reflejan la misma selección. El perfil y la cuadrícula conservan el valor elegido. |
| [ ] | Usa lazo, mueve una forma enlazada, arrastra un control y desliza un segmento con el dedo. Deshaz y rehace cada gesto en Focus y en la nota. | Un paso por operación. Los conectores siguen la forma, vuelve la geometría previa y la tinta de otras cajas queda intacta. |
| [ ] | Con PC y tablet en copias de prueba, usa el protocolo de [integración](../architecture/SYNC_SPLIT.md). Dibuja y redimensiona, desconecta, reconecta y cambia el escritor. Cambia de nota durante un guardado y reabre. | Sin trazos duplicados, extremos remotos pendientes ni ecos de altura. Coinciden elementos, alturas y contenido persistido en ambos equipos. |

Registra por pasada la nota, orientación, Hz, versión de Obsidian, p95 de penMove, penUp, paint y focusPaint, cuadros sobre presupuesto, memoria inicial/máxima/final y pendientes de guardado. Compara con la misma escena y frecuencia del cierre de 3.6. A 120 Hz son 8,33 ms por cuadro. Si hay deriva, conserva captura, informe y pasos precisos antes de repetir. El HUD mide tiempos de software. La latencia punta-pantalla requiere observación externa.

## Protocolo de referencia

Hitos 2.1 a 2.3.1 · 12 de diciembre de 2026. El informe pertenece a la vista actual. Cópialo antes de cambiar de nota, de modo de lectura o de desactivar el HUD.

## Preparación

1. Comprueba que llegó el nuevo main.js y recarga Apolo Canvas. En una nota en edición, abre la paleta de comandos.
2. Ejecuta **Diagnóstico · Crear tres notas de prueba (incluye 8.000 trazos)** una sola vez. Espera el aviso de finalización. Escribe archivos reales en una carpeta nueva llamada *Apolo Canvas - Pruebas* y los SVG en la carpeta central. Si la carpeta existe, añade un número. Si usas sincronización, espera a que termine antes de medir.
3. Ejecuta **Mostrar/Ocultar diagnóstico de eventos S-Pen en pantalla**. También se puede activar en ajustes. La preferencia se conserva entre notas.

| Nota | Contenido inicial |
|---|---|
| 01 Caja corta | Una caja con 24 trazos |
| 02 Clase mixta | Tres secciones, 36 trazos libres y 360 en cajas |
| 03 Estrés | Diez páginas de 800 trazos cada una |

## Una pasada

Empieza en vertical u horizontal y conserva esa orientación y la misma frecuencia de pantalla. Usa la primera caja de cada nota.

1. Vuelve al comienzo y al 100 %. Espera a que se estabilice la vista. Ejecuta **Diagnóstico · Reiniciar mediciones**.
2. Escribe durante diez segundos, apoya la palma y anota si hubo desplazamientos accidentales. Deshaz tus marcas para recuperar la escena.
3. Desplázate hacia abajo y arriba. Haz un pellizco del 100 % al 200 % y vuelve. Deja una pausa breve entre acciones.
4. Entra en Focus, amplía al 200 %, desplázate y vuelve al 90 % antes de salir. Comprueba que el editor vuelve al mismo lugar.
5. Ejecuta **Diagnóstico · Ver y copiar informe**. Indica modelo, Hz y escena con número de pasada. Pulsa **Copiar informe** y pégalo fuera de la nota de prueba. Si el portapapeles está restringido, copia manualmente el texto seleccionado.

Repite tres veces por nota. Para comparar memoria, haz una pasada aparte con 30 entradas y salidas de Focus sin reiniciar las métricas entre ellas. Copia el informe al terminar. Desactiva el HUD al acabar.

## Lectura del informe

- **frames** mide intervalos entre callbacks de animación durante escritura, desplazamiento, zoom y transiciones de Focus. Los FPS son una estimación del ritmo de esos callbacks. Se conservan las últimas 600 muestras por serie. Los contadores de 60 y 120 Hz comparan con 16,67 y 8,33 ms respectivamente. Usa el que corresponda. Un valor nulo indica falta de muestras.
- **eventToPaint** mide desde el primer evento del lápiz pendiente de dibujo hasta completar el pintado en software. No mide la respuesta física de la pantalla.
- **bitmapBytes** estima cuatro bytes por píxel de las capas de tinta, el lienzo de trazo en curso y la caché de trazos. Se indican inicio y máximo observado. Desde 2.3.1 incluye también las copias de transición observadas. Quedan fuera la memoria del proceso y las texturas del sistema.
- **visibleStrokes** cuenta trazos cuyas cajas de límites intersectan la vista. **rejectedTouches** cuenta contactos descartados por el filtro durante la navegación. Una palma y un dedo rechazado por error cuentan igual. **pendingNotes** incluye escrituras en curso.
- La orientación, las dimensiones y el zoom se toman al generar el informe. Ningún dato se envía por red desde el diagnóstico. El informe incluye los campos manuales y las métricas, sin contenido, rutas ni posiciones del lápiz.

## Perfilado 2.3.1

1. En OrionVault recarga el plugin y ejecuta **Diagnóstico · Verificar build instalada**. Para este ensayo se espera **v0.2.1 · 2.3.1 · 0c6972e27c21**. El comando comprueba que coincidan los identificadores del JS cargado y del manifiesto. La prueba local de distribución verifica también los estilos.
2. Reutiliza la nota de estrés en edición. Activa el HUD y reinicia las mediciones. Haz cinco trazos separados en una misma caja, esperando que terminen los guardados entre trazos. Copia el informe como «Estrés · editor».
3. Reinicia, entra en Focus sobre esa caja, repite los cinco trazos y sal. Tras el último guardado, copia «Estrés · Focus». Si quieres restaurar la escena, deshaz las marcas después de copiar los informes.

### Cómo leer metrics.profile

- **operations** separa penMove, penUp, history, index, paint, focusPaint, cacheBuild, freeze, focusEnter y focusExit. Las dos últimas miden el trabajo síncrono de apertura y cierre. La animación se analiza con frames.focus.
- **snapshot**, **serialize**, **fingerprint**, **svg** e **idbClone** registran tiempo transcurrido durante operaciones síncronas. Cada SVG generado tiene una muestra aunque se omita la escritura. idbClone mide la llamada a put del almacén.
- **idbPut**, **idbConfirm**, **vaultRead**, **vaultWrite**, **embeds** y **persist** incluyen esperas y trabajo anidado. persist abarca el guardado en el vault. Los tiempos no son aditivos ni equivalen a CPU o E/S puras.
- **longTask** registra tareas largas de toda la vista web cuando longTasksSupported es verdadero. Una tarea puede pertenecer a otro plugin. Los campos n, medianMs, p95Ms, maxMs, over50Ms y over100Ms reflejan hasta 600 observaciones recientes por serie. sessionCount y sessionTotalMs abarcan toda la sesión. Las series ausentes no recibieron muestras.
- **cache** registra reutilizaciones, creaciones y trazos dibujados directamente. **breakdownBytes** muestra las capas, la tinta en curso, la caché y las transiciones. **profile.peakBreakdownBytes** conserva el reparto en el mayor total observado.
