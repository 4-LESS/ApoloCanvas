# Separación de Apolo Live Sync

Canvas mantiene la tinta y el guardado local. Apolo Live Sync gestiona la red y Markdown. Los dos plugins se distribuyen por separado y se comunican por la API v1.

## Registro

- A.1 · Transporte y Yjs retirados de Canvas. La integración usa la API v1. Se reconciliaron dependencias y lockfile. (d57031378f70)

- A.2 · Paneles de la misma ruta comparten documento, historial y sesión. Cada vista conserva índice y selección. Se verificaron dos ediciones consecutivas y recarga desde disco en 10 pruebas de DocumentSession. (7e8ffd6bf629)
