# Archivo histórico · Sincronización sobre Tailscale

La propuesta siguiente es anterior a la separación. Consultar la [integración vigente](SYNC_SPLIT.md) y las [pruebas en tablet](../releases/TABLET_TESTS.md).

Propuesta experimental del 12 de diciembre de 2026. La versión actual mantiene su guardado local. No abre puertos ni depende de Termux.

## Cuándo empezar

Tras 2.3.4, probar un prototipo aislado con dos dispositivos aprovechando las operaciones de tinta. Integrar la colaboración en la fase 3 al separar la sesión, los cambios del documento y el almacenamiento. Mantenerlo opcional hasta superar las pruebas de reconexión de la fase 4.

## Primer experimento

1. Empezar con PC y Galaxy Tab y una nota de prueba V2 ya sincronizada con el mismo identificador, cajas y revisión base. Una nota nueva puede carecer de manifiesto. Ante una identidad ambigua, rechazar la sesión.
2. Usar un receptor temporal en el PC y la tablet como cliente. Restringirlo a dispositivos autorizados de la red privada, autenticar a los pares y validar el tamaño y formato de mensajes. Evitar claves en el vault sincronizado. No depender de un puente de S-Pen existente.
3. Enviar únicamente tinta sintética con identificador de sesión, dispositivo, nota, caja, trazo y secuencia. Dibujar en una capa temporal ajena al historial, al documento y al guardado. Descartar duplicados y caducar trazos incompletos. Al desconectar, el vault debe quedar intacto.
4. Medir RTT, variación, tiempo hasta dibujar y coste en los FPS del emisor. Distinguir enlace directo y retransmitido. Para validar menos de 40 ms de extremo a extremo usar una grabación de ambas pantallas o relojes sincronizados con error conocido. Dividir el RTT por dos no demuestra esa latencia.
5. Repetir en Android con Android. Un WebSocket requiere un extremo que escuche. Validar un servicio auxiliar en al menos uno de los móviles, su ciclo de vida en segundo plano y la conectividad desde la WebView antes de asumir que cualquier combinación de equipos funcionará.

[Tailscale puede retransmitir tráfico](https://tailscale.com/docs/reference/connection-types). Las [limitaciones móviles de Obsidian](https://docs.obsidian.md/Plugins/Getting%20started/Mobile%20development) impiden asumir que un listener de Node funcione dentro del plugin en Android.

## Integración posterior

- **Sesión.** Un enlace por par, iniciativa de conexión determinista, negociación de protocolo, reconexión y comparación de revisiones. Cuatro dispositivos requieren como máximo seis enlaces. LiveSyncBus entrega operaciones a la sesión. CanvasController consume una proyección.
- **Documento.** Separar previsualizaciones efímeras de operaciones confirmadas. Aplicar altas, borrados, cambios de caja y deshacer por identificador de operación. Conservar operaciones locales sin confirmar en un diario por dispositivo hasta recibir acuse duradero del escritor.
- **Texto.** Probar [Yjs con CodeMirror 6](https://github.com/yjs/y-codemirror.next) en un editor aislado, con anclas relativas y transacciones remotas sin eco. Verificar compatibilidad con Obsidian. Una alternativa inicial es un único editor de texto y una vista remota de solo lectura con entrada de tinta.
- **Archivos.** Obsidian puede guardar Markdown independientemente de la cola de Apolo. La cola también actualiza incrustaciones en el Markdown. Coordinar ambos caminos, las mutaciones de cajas, la exportación, el renombre y el cierre. [Syncthing genera copias de conflicto](https://docs.syncthing.net/users/syncing.html) si dos réplicas cambian el mismo archivo de forma divergente.
- **Particiones.** Elegir al primer equipo visible falla cuando se corta la red y ambos se consideran líderes. Empezar con escritor explícito por sesión. Transferir la autoridad solo tras confirmar el último estado y verificar que la réplica receptora está al día. Si se pierde contacto, mantener operaciones locales y suspender la publicación compartida. Para relevo automático se necesita arbitraje con exclusión verificable de escritores antiguos. Con dos nodos aislados no se puede garantizar simultáneamente disponibilidad de escritura y exclusividad sin un tercero.

## Condiciones para habilitar guardado compartido

Simular duplicados, desorden, suspensión de Android, salida del escritor durante una grabación, partición, llegada tardía de archivos y reconexión de un tercer equipo. Verificar convergencia de texto y tinta, ausencia de escrituras concurrentes, recuperación tras cierre y reapertura en frío de Markdown, JSON y SVG. Hasta entonces, usar copias de prueba.
