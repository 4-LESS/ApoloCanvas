# Apolo Canvas

Plugin personal para escribir con el S-Pen sobre notas Markdown en Obsidian. Permite anotar al vuelo sobre el editor y ordenar esquemas en bloques de escritura. Focus abre una caja en una superficie propia y conserva la barra de herramientas.

[Documentación](docs/README.md) · [Guía técnica](docs/architecture/ARCHITECTURE.md) · [Cambios](docs/releases/CHANGELOG.md) · [Roadmap](docs/planning/ROADMAP.md) · [Plan detallado](docs/planning/IMPLEMENTATION_PLAN.md)

## Instalación y actualización

Consulta la versión, el hito y la build en [manifest.json](manifest.json). Requiere Obsidian 1.5.0 o posterior. Funciona en escritorio y móvil sin instalar un puente Android.

1. En el PC, desde la raíz del proyecto, usar Node.js 24 y npm. La última ejecución local utilizó Node.js 24.15.0.
2. Instalar las dependencias del archivo de bloqueo, compilar y ejecutar las pruebas.

```sh
npm ci
npm run build
npm test
```

3. Para una instalación nueva, copiar `main.js`, `manifest.json` y `styles.css` juntos a `.obsidian/plugins/apolo-canvas/` en el vault. Si el repositorio ya está en el directorio activo del plugin, compilar ahí y evitar una segunda instalación. Conservar `data.json` al actualizar.
4. Recargar Obsidian y activar Apolo Canvas en los plugins de la comunidad. En la tablet basta con instalar los tres archivos de la misma compilación.

Tras sincronizar, ejecuta **Diagnóstico · Verificar build instalada**. El aviso compara el código cargado con el manifiesto en disco. El [informe](docs/releases/TABLET_TESTS.md) incluye el identificador de la build que ejecutó la prueba.

## Tomar apuntes

- **Escritura libre.** Abrir una nota en edición, activar el lápiz y escribir. Para volver al texto, ejecutar *Alternar modo lápiz / modo teclado* con Alt+P. En PC se puede habilitar *Alternar dibujo con ratón*.
- **Bloques.** Ejecutar *Insertar canvas*. Los tres puntos de la derecha permiten cambiar el papel, el acento y el ajuste de altura. El ancho sigue la columna. El tirador inferior ajusta la altura.
- **Focus.** Usar el icono superior izquierdo para entrar y salir. La primera apertura empieza al 90 %. Al volver se recupera la cámara de esa caja durante la sesión. Navegar con dos dedos y usar el indicador de zoom para ajustar al ancho. La barra se desplaza con la misma selección de herramientas.
- **Edición.** El lazo permite mover, duplicar, recolorear, ordenar, eliminar o enlazar una selección. El borrador puede cortar trazos. Deshacer y rehacer también están disponibles en la paleta de comandos.

## Qué respaldar y sincronizar

En el formato V2, una nota con tinta libre y una caja puede tener esta distribución. Las rutas parten de la raíz del vault.

```text
Clases/Física.md
Clases/.apolo/Física.manifest.json
Clases/.apolo/Física.global.json
_apolo_assets/<noteId>.<boxId>.svg
```

El manifiesto identifica la nota y sus recursos. El JSON global contiene las anotaciones libres. Cada SVG central conserva datos de la caja y su representación visual. La carpeta central es configurable en los ajustes. Incluir **las carpetas ocultas .apolo de cada directorio y la carpeta central completa** en la sincronización y los respaldos. Conservar también los archivos antiguos si existen notas sin migrar.

Antes de cambiar de dispositivo, ejecutar *Guardar tinta ahora*, esperar a que termine la sincronización y comprobar la nota en el destino. Evitar editar la misma nota simultáneamente. Para exportar una nota individual, usar *Export note as portable .apnote package*. Verificar el paquete en una copia del vault antes de depender de él.

## Si falta tinta o falla el guardado

1. Mantener abierta la sesión que todavía muestra los trazos. Pausar la sincronización y conservar una copia de los archivos de ambos dispositivos antes de reemplazar nada.
2. Comprueba el espacio y los permisos. *Guardar tinta ahora* guarda la nota activa. Si hay un aviso, mantén Obsidian abierto y usa *Reintentar guardados pendientes*. Ante cambios externos, abre *Revisar tinta recuperable* y elige *Crear copia*. *Restaurar aquí* requiere que los archivos coincidan con la base de la edición. *Decidir después* conserva la revisión local.
3. En una copia separada del vault, restaurar Markdown, manifiesto, tinta global y SVG de una misma revisión. Comprobar escritura libre, cajas y lectura tras reabrir. Conservar las dos versiones si hay conflicto.
4. Reanudar la sincronización una vez verificado el contenido. Posponer migraciones y limpieza de recursos huérfanos mientras se investiga una pérdida.

## Limitaciones conocidas

En desarrollo cada nota tiene su propio guardado pendiente. La recuperación usa IndexedDB en este dispositivo. Sin espacio local o si la app se cierra antes de completar la copia puede perderse la última revisión. Los pliegues y párrafos con muchas líneas pueden afectar al anclaje. Quedan por medir latencia, memoria y fluidez en la Galaxy Tab, y por validar rotación y teclado virtual. La [validación de integración](docs/releases/VALIDATION.md) cubre una salida de Focus en horizontal. El [diagnóstico de Galaxy Tab](docs/releases/TABLET_TESTS.md) permite generar escenas de prueba y copiar un informe de rendimiento. El [roadmap](docs/planning/ROADMAP.md) identifica las pruebas pendientes.
