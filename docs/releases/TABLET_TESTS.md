# Galaxy Tab · Diagnóstico y escenas

Hitos 2.1 y 2.2 · 12 de diciembre de 2026. El informe pertenece a la vista actual. Cópialo antes de cambiar de nota, de modo de lectura o de desactivar el HUD.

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
- **bitmapBytes** estima cuatro bytes por píxel de las capas de tinta, el lienzo de trazo en curso y la caché de trazos. Se indican inicio y máximo observado. Quedan fuera memoria del proceso, texturas del sistema y copias de transición.
- **visibleStrokes** cuenta trazos cuyas cajas de límites intersectan la vista. **rejectedTouches** cuenta contactos descartados por el filtro durante la navegación. Una palma y un dedo rechazado por error cuentan igual. **pendingNotes** incluye escrituras en curso.
- La orientación, las dimensiones y el zoom se toman al generar el informe. Ningún dato se envía por red desde el diagnóstico. El informe incluye los campos manuales y las métricas, sin contenido, rutas ni posiciones del lápiz.
