import { App, Notice, Plugin, PluginSettingTab, Setting } from 'obsidian';
import type { BoxAccentColor, BoxBgTheme, BoxGridStyle, ToolbarSlot } from '../../core/types.ts';
import {
    DEFAULT_CENTRAL_ASSETS_DIR,
    ensureCentralAssetsNoMedia,
    normalizeCentralAssetsDir,
    syncVaultUserIgnoreFilter,
} from '../../io/ApnoteBundle.ts';
import {
    loadLocalLiveSyncConfig,
    parsePairingInput,
    saveLocalLiveSyncConfig,
} from '../../sync/LiveSyncConfig.ts';
import { ColorPaletteManager } from './ColorPaletteManager.ts';
import type { SettingsHost } from './SettingsHost.ts';

export class ApoloCanvasSettingsTab extends PluginSettingTab {
    private readonly host: SettingsHost;
    private colorPaletteManager?: ColorPaletteManager;

    constructor(app: App, plugin: Plugin, host: SettingsHost) {
        super(app, plugin);
        this.host = host;
    }

    override hide(): void {
        super.hide();
        this.colorPaletteManager?.destroy();
        this.colorPaletteManager = undefined;
    }

    display(): void {
        const { containerEl } = this;
        containerEl.empty();
        containerEl.createEl('h2', { text: 'Apolo Canvas' });

        new Setting(containerEl)
            .setName('Posición de la barra')
            .setDesc('Ranura inicial donde se acopla la barra flotante.')
            .addDropdown(dd => dd
                .addOption('tc', 'Arriba centro (horizontal)')
                .addOption('tl', 'Arriba izquierda (horizontal)')
                .addOption('tr', 'Arriba derecha (horizontal)')
                .addOption('ml', 'Borde izquierdo (vertical)')
                .addOption('mr', 'Borde derecho (vertical)')
                .addOption('bc', 'Abajo centro (horizontal)')
                .addOption('bl', 'Abajo izquierda (horizontal)')
                .addOption('br', 'Abajo derecha (horizontal)')
                .setValue(this.host.settings.toolbarSlot)
                .onChange(async value => {
                    this.host.settings.toolbarSlot = value as ToolbarSlot;
                    await this.host.saveSettings();
                }));

        new Setting(containerEl)
            .setName('Color por defecto de la pluma')
            .addColorPicker(color => color
                .setValue(this.host.settings.defaultPenColor)
                .onChange(async value => {
                    this.host.settings.defaultPenColor = value;
                    if (this.host.settings.toolState) {
                        this.host.settings.toolState.pen.color = value;
                    }
                    await this.host.saveSettings();
                }));

        new Setting(containerEl)
            .setName('Grosor por defecto')
            .addSlider(slider => slider
                .setLimits(1, 12, 0.5)
                .setValue(this.host.settings.defaultPenWidth)
                .setDynamicTooltip()
                .onChange(async value => {
                    this.host.settings.defaultPenWidth = value;
                    if (this.host.settings.toolState) {
                        this.host.settings.toolState.pen.width = value;
                    }
                    await this.host.saveSettings();
                }));

        new Setting(containerEl)
            .setName('Rechazo de palma S-Pen')
            .setDesc('Milisegundos de enfriamiento tras contacto del lápiz en que los toques de los dedos se ignoran.')
            .addSlider(slider => slider
                .setLimits(100, 1000, 25)
                .setValue(this.host.settings.palmRejectionCooldownMs)
                .setDynamicTooltip()
                .onChange(async value => {
                    this.host.setPalmRejectionCooldown(value);
                    await this.host.saveSettings();
                }));

        new Setting(containerEl)
            .setName('Demora de autoguardado')
            .addSlider(slider => slider
                .setLimits(100, 2000, 100)
                .setValue(this.host.settings.autoSaveDebounceMs)
                .setDynamicTooltip()
                .onChange(async value => {
                    this.host.settings.autoSaveDebounceMs = value;
                    this.host.setAutoSaveDelay(value);
                    await this.host.saveSettings();
                }));

        new Setting(containerEl)
            .setName('Modo lápiz activo')
            .setDesc('Permite dibujar directamente con el S-Pen sobre la nota.')
            .addToggle(toggle => toggle
                .setValue(this.host.settings.penInputEnabled)
                .onChange(async value => {
                    this.host.settings.penInputEnabled = value;
                    this.host.setPenInput(value);
                    await this.host.saveSettings();
                }));

        new Setting(containerEl)
            .setName('Dibujo con ratón en escritorio')
            .setDesc('Permite dibujar usando el ratón además del S-Pen / stylus.')
            .addToggle(toggle => toggle
                .setValue(this.host.settings.enableMouseDrawing)
                .onChange(async value => {
                    this.host.setMouseDrawing(value);
                    await this.host.saveSettings();
                }));

        new Setting(containerEl)
            .setName('Hold-to-snap (Formas automáticas)')
            .setDesc('Al mantener quieto el lápiz ~360 ms al final del trazo, se convierte en una forma editable (línea, flecha, rectángulo, elipse, triángulo o diamante).')
            .addToggle(toggle => toggle
                .setValue(this.host.settings.shapeRecognition)
                .onChange(async value => {
                    this.host.settings.shapeRecognition = value;
                    this.host.setShapeRecognition(value);
                    await this.host.saveSettings();
                }));

        containerEl.createEl('h3', { text: 'Perfiles de Favoritos' });

        new Setting(containerEl)
            .setName('Sincronizar perfiles de favoritos (Lápices y Formas)')
            .setDesc('Al cambiar de perfil de favoritos en Lápices o Marcadores, cambia automáticamente al perfil equivalente en Formas.')
            .addToggle(toggle => toggle
                .setValue(Boolean(this.host.settings.toolState?.syncFavoriteProfiles))
                .onChange(async value => {
                    this.host.favorites.toggleSyncFavoriteProfiles(value);
                    await this.host.saveSettings();
                }));

        const renderProfileSection = (
            heading: string,
            profiles: Array<{ id: string; name: string }>,
            addLabel: string,
            placeholder: string,
            onRename: (id: string, val: string) => Promise<boolean>,
            onDelete: (id: string) => Promise<boolean>,
            onCreate: (name: string) => Promise<void>,
        ) => {
            containerEl.createEl('h4', { text: heading });
            const canDelete = profiles.length > 1;
            profiles.forEach((prof) => {
                const setting = new Setting(containerEl)
                    .addText(text => text.setValue(prof.name).setPlaceholder('Nombre del perfil').onChange(async val => { await onRename(prof.id, val); }))
                    .addExtraButton(btn => btn
                        .setIcon('trash')
                        .setTooltip(canDelete ? 'Eliminar perfil' : 'No se puede eliminar el único perfil')
                        .setDisabled(!canDelete)
                        .onClick(async () => { if (canDelete) { await onDelete(prof.id); this.display(); } }));
                setting.settingEl.style.borderTop = 'none';
                setting.settingEl.style.padding = '4px 0';
            });
            let newName = '';
            new Setting(containerEl)
                .setName(addLabel)
                .addText(text => text.setPlaceholder(placeholder).onChange(val => { newName = val; }))
                .addButton(btn => btn.setButtonText('+ Añadir').setCta().onClick(async () => {
                    await onCreate(newName.trim() || 'Nuevo perfil');
                    newName = '';
                    this.display();
                }));
        };

        renderProfileSection(
            'Perfiles de Trazos (Plumas y Marcadores)',
            this.host.favorites.getStrokeFavoriteProfiles(),
            'Añadir perfil de trazos',
            'Ej: Matemáticas',
            (id, val) => this.host.favorites.renameStrokeProfile(id, val),
            (id) => this.host.favorites.deleteStrokeProfile(id),
            (name) => this.host.favorites.createStrokeProfile(name),
        );
        renderProfileSection(
            'Perfiles de Formas',
            this.host.favorites.getShapeFavoriteProfiles(),
            'Añadir perfil de formas',
            'Ej: Diagramas',
            (id, val) => this.host.favorites.renameShapeProfile(id, val),
            (id) => this.host.favorites.deleteShapeProfile(id),
            (name) => this.host.favorites.createShapeProfile(name),
        );

        this.colorPaletteManager?.destroy();
        this.colorPaletteManager = new ColorPaletteManager(this.host);
        const paletteContainer = containerEl.createDiv();
        this.colorPaletteManager.render(paletteContainer);

        containerEl.createEl('h3', { text: 'Cajas de Dibujo (Canvas)' });

        new Setting(containerEl)
            .setName('Altura inicial por defecto')
            .setDesc('Altura en píxeles al insertar un nuevo canvas debajo del bloque activo.')
            .addText(text => text
                .setPlaceholder('280')
                .setValue(String(this.host.settings.defaultBoxHeight || 280))
                .onChange(async value => {
                    const num = parseInt(value, 10);
                    if (!isNaN(num) && num >= 120 && num <= 3000) {
                        this.host.settings.defaultBoxHeight = num;
                        await this.host.saveSettings();
                    }
                }));

        new Setting(containerEl)
            .setName('Estilo de rejilla por defecto')
            .setDesc('Patrón de fondo para nuevas cajas de dibujo.')
            .addDropdown(dd => dd
                .addOption('dots', 'Puntos (Dots)')
                .addOption('grid', 'Cuadrícula (Grid)')
                .addOption('ruled', 'Rayas horizontales (Ruled)')
                .addOption('none', 'En blanco (Sin rejilla)')
                .setValue(this.host.settings.defaultBoxGridStyle || 'dots')
                .onChange(async value => {
                    this.host.settings.defaultBoxGridStyle = value as BoxGridStyle;
                    await this.host.saveSettings();
                }));

        new Setting(containerEl)
            .setName('Densidad de la rejilla por defecto')
            .setDesc('Número de divisiones relativas al ancho de la columna (ancho / N).')
            .addDropdown(dd => dd
                .addOption('40', 'Fina (40 divisiones)')
                .addOption('32', 'Normal (32 divisiones)')
                .addOption('24', 'Amplia (24 divisiones)')
                .setValue(String(this.host.settings.defaultBoxGridDensity || 32))
                .onChange(async value => {
                    this.host.settings.defaultBoxGridDensity = parseInt(value, 10);
                    await this.host.saveSettings();
                }));

        new Setting(containerEl)
            .setName('Tema de fondo por defecto')
            .setDesc('Color y apariencia del fondo de las cajas de dibujo (afecta a todos los canvas retroactivamente).')
            .addDropdown(dd => dd
                .addOption('default', 'Gris oscuro (#1f1f21)')
                .addOption('pitch-black', 'Negro puro (#000000 - OLED)')
                .addOption('graphite', 'Gris grafito (#27272a)')
                .addOption('transparent', 'Transparente (Sin fondo)')
                .setValue(this.host.settings.defaultBoxBgTheme || 'default')
                .onChange(async value => {
                    await this.host.updateGlobalBgTheme(value as BoxBgTheme);
                }));

        new Setting(containerEl)
            .setName('Color de fondo personalizado (Opcional)')
            .setDesc('Color hexadecimal si deseas un tono específico en lugar de los predefinidos (ej. #18181b).')
            .addText(text => text
                .setPlaceholder('#1f1f21')
                .setValue(this.host.settings.defaultBoxCustomBgColor || '')
                .onChange(async value => {
                    this.host.settings.defaultBoxCustomBgColor = value.trim();
                    await this.host.saveSettings();
                }));

        new Setting(containerEl)
            .setName('Color de acento lateral por defecto')
            .setDesc('Franja de color identificativa en el borde izquierdo de la caja (solo para nuevos espacios).')
            .addDropdown(dd => dd
                .addOption('purple', 'Morado (#a98bff)')
                .addOption('blue', 'Azul (#3b82f6)')
                .addOption('emerald', 'Esmeralda (#10b981)')
                .addOption('amber', 'Ámbar (#f59e0b)')
                .addOption('coral', 'Coral (#f43f5e)')
                .addOption('neutral', 'Gris neutro')
                .addOption('none', 'Desactivado (Sin barra)')
                .setValue(this.host.settings.defaultBoxAccentColor || 'purple')
                .onChange(async value => {
                    this.host.setDefaultBoxAccentColor(value as BoxAccentColor);
                    await this.host.saveSettings();
                }));

        new Setting(containerEl)
            .setName('Contorno exterior (Borde de 1px)')
            .setDesc('Activa un sutil borde perimetral de 1px alrededor de toda la tarjeta además del acento izquierdo.')
            .addToggle(toggle => toggle
                .setValue(this.host.settings.defaultBoxBorderOutline ?? false)
                .onChange(async value => {
                    this.host.settings.defaultBoxBorderOutline = value;
                    await this.host.saveSettings();
                }));

        new Setting(containerEl)
            .setName('Diagnóstico de eventos S-Pen en pantalla')
            .setDesc('Muestra eventos, FPS, latencia de software y memoria estimada. Usa «Diagnóstico · Ver y copiar informe» antes de cambiar de nota.')
            .addToggle(toggle => toggle
                .setValue(this.host.settings.showSpenDebugHud ?? false)
                .onChange(async value => {
                    this.host.setSpenDebugHud(value);
                    await this.host.saveSettings();
                }));

        containerEl.createEl('h3', { text: 'Almacenamiento y Compatibilidad (v2)' });

        let pendingAssetsDir = this.host.settings.centralAssetsDir || DEFAULT_CENTRAL_ASSETS_DIR;
        new Setting(containerEl)
            .setName('Carpeta central de SVGs')
            .setDesc('Carpeta única en la raíz del vault donde se guardan los SVGs de respaldo de las cajas de dibujo (por defecto: _apolo_assets).')
            .addText(text => {
                text.setPlaceholder(DEFAULT_CENTRAL_ASSETS_DIR)
                    .setValue(pendingAssetsDir)
                    .onChange(value => {
                        pendingAssetsDir = value;
                    });
                text.inputEl.addEventListener('blur', () => {
                    void (async () => {
                        const prevDir = this.host.settings.centralAssetsDir;
                        const nextDir = normalizeCentralAssetsDir(pendingAssetsDir);
                        if (nextDir !== pendingAssetsDir) {
                            text.setValue(nextDir);
                        }
                        if (nextDir === prevDir) return;
                        this.host.settings.centralAssetsDir = nextDir;
                        this.host.updateCentralAssetsDir(nextDir, prevDir);
                        await this.host.saveSettings();
                        await ensureCentralAssetsNoMedia(this.app.vault, nextDir);
                    })();
                });
            });

        new Setting(containerEl)
            .setName('Excluir carpeta de SVGs de búsqueda y grafo')
            .setDesc('Añade automáticamente la carpeta central de SVGs a "Archivos excluidos" (userIgnoreFilters) de Obsidian para que no aparezcan en el buscador, Quick Switcher, grafo ni autocompletado [[, manteniendo el renderizado nativo de embeds.')
            .addToggle(toggle => toggle
                .setValue(this.host.settings.excludeCentralAssetsFromSearch ?? true)
                .onChange(async value => {
                    this.host.settings.excludeCentralAssetsFromSearch = value;
                    await this.host.saveSettings();
                    syncVaultUserIgnoreFilter(
                        this.app.vault,
                        this.host.settings.centralAssetsDir,
                        value,
                    );
                }));

        containerEl.createEl('h3', { text: 'Live Sync sobre Tailscale (Global · Tinta + Markdown)' });
        containerEl.createEl('p', {
            text: 'Configuración local por dispositivo (localStorage). Nunca se guarda en data.json ni se sincroniza por Syncthing.',
            cls: 'setting-item-description',
        });

        const liveCfg = loadLocalLiveSyncConfig();

        new Setting(containerEl)
            .setName('Conexión global permanente')
            .setDesc('Se conecta automáticamente al abrir Obsidian y cambia de sala al instante cuando cambias de nota.')
            .addToggle(toggle => toggle
                .setValue(liveCfg.autoConnect)
                .onChange(value => {
                    saveLocalLiveSyncConfig({ autoConnect: value });
                    if (value) this.host.liveSync.connectGlobalLiveSync(false);
                    else this.host.liveSync.disconnectGlobalLiveSync(false);
                }));

        new Setting(containerEl)
            .setName('Sincronizar texto Markdown en vivo (Yjs)')
            .setDesc('Transmite cada tecla e inserción de cajas en tiempo real por el mismo WebSocket de Tailscale.')
            .addToggle(toggle => toggle
                .setValue(liveCfg.syncMarkdown)
                .onChange(value => {
                    saveLocalLiveSyncConfig({ syncMarkdown: value });
                }));

        new Setting(containerEl)
            .setName('Preferir rol de Escritor (evita conflictos Syncthing)')
            .setDesc('Solo el Escritor (recomendado: PC) persiste tinta y Markdown al vault durante la sesión; los demás colaboran sin generar archivos .sync-conflict.')
            .addToggle(toggle => toggle
                .setValue(liveCfg.preferWriter)
                .onChange(value => {
                    saveLocalLiveSyncConfig({ preferWriter: value });
                }));

        let pairPasteValue = '';
        new Setting(containerEl)
            .setName('Emparejamiento en 1 paso')
            .setDesc('Pega el enlace obsidian://apolo-live-sync?... o cópialo desde el PC para configurar otro dispositivo.')
            .addText(text => text
                .setPlaceholder('obsidian://apolo-live-sync?hub=...&token=...')
                .onChange(v => { pairPasteValue = v; }))
            .addButton(btn => btn
                .setButtonText('Aplicar')
                .onClick(() => {
                    const parsed = parsePairingInput(pairPasteValue);
                    if (!parsed) {
                        new Notice('Enlace de emparejamiento inválido.');
                        return;
                    }
                    saveLocalLiveSyncConfig({ hubUrl: parsed.hubUrl, token: parsed.token, autoConnect: true });
                    this.host.liveSync.connectGlobalLiveSync(false);
                    this.display();
                }))
            .addButton(btn => btn
                .setButtonText('Copiar enlace')
                .onClick(() => { void this.host.liveSync.copyLiveSyncPairingLink(); }));

        new Setting(containerEl)
            .setName('URL del Hub WebSocket')
            .setDesc('Recomendado con TLS: wss://aless.taild96df4.ts.net/apolo-sync')
            .addText(text => text
                .setPlaceholder('wss://aless.taild96df4.ts.net/apolo-sync')
                .setValue(liveCfg.hubUrl)
                .onChange(value => {
                    saveLocalLiveSyncConfig({ hubUrl: value });
                }));

        new Setting(containerEl)
            .setName('Token de sesión del Hub')
            .setDesc('Debe coincidir en todos los dispositivos conectados al mismo Hub.')
            .addText(text => {
                text.inputEl.type = 'password';
                text.setPlaceholder('Token secreto del Hub')
                    .setValue(liveCfg.token)
                    .onChange(value => {
                        saveLocalLiveSyncConfig({ token: value });
                    });
            });

        new Setting(containerEl)
            .setName('Nombre de este dispositivo')
            .setDesc(`Identificador local: ${liveCfg.deviceId}`)
            .addText(text => text
                .setPlaceholder('Galaxy Tab S10 / PC Windows')
                .setValue(liveCfg.deviceName)
                .onChange(value => {
                    saveLocalLiveSyncConfig({ deviceName: value });
                }));
    }
}
