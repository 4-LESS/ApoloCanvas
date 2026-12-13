# Separación de Apolo Live Sync

Canvas mantiene la tinta y el guardado local. Apolo Live Sync gestiona la red y Markdown. Los dos plugins se distribuyen por separado y se comunican por la API v1.

## Registro

- A.1 · Transporte y Yjs retirados de Canvas. La integración usa la API v1. Se reconciliaron dependencias y lockfile. (d57031378f70)

- A.2 · Paneles de la misma ruta comparten documento, historial y sesión. Cada vista conserva índice y selección. Se verificaron dos ediciones consecutivas y recarga desde disco en 10 pruebas de DocumentSession. (7e8ffd6bf629)

- A.3 · Canvas permanece local hasta que Sync confirme la ruta montada. Se retiró la resolución especulativa por manifiesto. Pruebas de A → B → A y descarga aprobadas. (2fbf1e072f1d)

- A.4 · El journal conserva los metadatos visuales fuera de document.boxes. El campo es opcional para checkpoints antiguos. Pasaron 23 pruebas de recuperación, incluida copia y restauración original. (23598cb77318)

- A.5 · Se comprobó el inicio sin Sync, conexión posterior, liberación de la sesión y retirada de listeners. El guardado local permanece a cargo de Canvas. (23598cb77318)

- C.1 · npm run test:sync comprueba la API v1 en ambas direcciones y usa un hub WebSocket local con dos clientes. Se probaron órdenes de carga, rol de escritor, envío de metadatos, A → B → A y retorno al guardado local. Obsidian y su interfaz están simulados. (23598cb77318)
