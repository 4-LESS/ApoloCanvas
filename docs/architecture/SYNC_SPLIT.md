# Separación de Apolo Live Sync

Canvas mantiene la tinta y el guardado local. Apolo Live Sync gestiona la red y Markdown. Los dos plugins se distribuyen por separado y se comunican por la API v1.

## Registro

- A.1 · Transporte y Yjs retirados de Canvas. La integración usa la API v1. Se reconciliaron dependencias y lockfile. (d57031378f70)

- A.2 · Paneles de la misma ruta comparten documento, historial y sesión. Cada vista conserva índice y selección. Se verificaron dos ediciones consecutivas y recarga desde disco en 10 pruebas de DocumentSession. (7e8ffd6bf629)

- A.3 · Canvas permanece local hasta que Sync confirme la ruta montada. Se retiró la resolución especulativa por manifiesto. Pruebas de A → B → A y descarga aprobadas. (2fbf1e072f1d)

- A.4 · El journal conserva los metadatos visuales fuera de document.boxes. El campo es opcional para checkpoints antiguos. Pasaron 23 pruebas de recuperación, incluida copia y restauración original. (23598cb77318)

- A.5 · Se comprobó el inicio sin Sync, conexión posterior, liberación de la sesión y retirada de listeners. El guardado local permanece a cargo de Canvas. (23598cb77318)

- C.1 · npm run test:sync comprueba la API v1 en ambas direcciones y usa un hub WebSocket local con dos clientes. Se probaron órdenes de carga, rol de escritor, envío de metadatos, A → B → A y retorno al guardado local. Obsidian y su interfaz están simulados. (23598cb77318)

## Puesta en marcha

Instalar los archivos main.js, manifest.json y styles.css de cada plugin en su propia carpeta del vault. El ID de Sync es apolo-live-sync. Los ajustes de conexión y la activación del hub se gestionan allí. El hub embebido se ejecuta en escritorio. Canvas solo utiliza el canal apolo-canvas. La API v1 comunica el rol y la sala confirmada y puede retirarse en caliente.

Los clientes actuales usan SHA-256 de la ruta relativa normalizada en NFC, conservando mayúsculas. Actualizar ambos dispositivos de forma coordinada y usar las mismas rutas. Un cambio de nombre cambia la sala. La sincronización de archivos debe propagar el cambio de nombre. La identidad V2 del SVG se mantiene independiente.

## Evidencia de cierre

- Canvas 0.3.0 · 23598cb77318. 625 pruebas en 106 suites.
- Apolo Live Sync 0.1.0 · 4ac661b6c6be. 10 pruebas en 3 suites.
- Contrato TypeScript compatible en ambas direcciones. Una prueba de integración con dos clientes y transporte WebSocket real en 127.0.0.1. Se simuló la interfaz de Obsidian.
- Dos compilaciones por plugin con SHA-256 idéntico por archivo para main.js, manifest.json y styles.css.
- Cero ciclos estáticos de ejecución en ambos árboles según scripts/audit-architecture.mjs. Los tipos borrados y las importaciones dinámicas quedan fuera de ese análisis.

| Grafo ampliado | Nodos | Aristas | Comunidades | Grados de símbolos |
|---|---:|---:|---:|---|
| Canvas | 3.174 | 10.020 | 144 | CanvasController 108, PersistenceQueue 71, ApoloCanvasPlugin 39, LiveSyncCoordinator 18 |
| Sync | 329 | 724 | 12 | LiveSyncCoordinator 52, ApoloLiveSyncPlugin 5 |

En el grafo limitado a src, CanvasController tiene grado 96. Los grafos ampliados se generaron por separado con Graphify y excluyen main.js. No contabilizan las llamadas que cruzan la API dinámica. La prueba de integración cubre ese límite.

## Reproducción

En cada raíz con Node 24 ejecutar npm ci, npm test y npm run build. Con ambos árboles hermanos y sus dependencias instaladas, ejecutar desde Canvas:

```powershell
npm.cmd run test:sync
node scripts/audit-architecture.mjs --graphify
node scripts/audit-architecture.mjs ../apolo-live-sync/src
```

En cada raíz regenerar el grafo ampliado con estos comandos.

```powershell
graphify extract . --code-only --exclude main.js --out .
graphify cluster-only . --no-label
```

[Validación física pendiente](../releases/TABLET_TESTS.md). Las pruebas locales no miden la latencia táctil ni el comportamiento en segundo plano de Android.
