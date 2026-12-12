// Compiled into main.js. Obsidian may still be running an older build after sync.
declare const __APOLO_VERSION__: string;
declare const __APOLO_MILESTONE__: string;
declare const __APOLO_BUILD__: string;

export const BUILD = {
    version: __APOLO_VERSION__,
    milestone: __APOLO_MILESTONE__,
    build: __APOLO_BUILD__,
};
export const buildLabel = 'Apolo Canvas v' + BUILD.version + ' · Hito ' + BUILD.milestone + ' · Build ' + BUILD.build;
