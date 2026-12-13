import { WidgetType } from '@codemirror/view';
import { BoxRegistry } from '../../core/BoxRegistry.ts';
import type { BoxBgTheme } from '../../core/types.ts';
import { createDotsIcon } from '../../ui/theme.ts';

export interface BoxWidgetSnapshot {
    height: number;
    gridVisible: boolean;
    gridStyle: string;
    bgTheme: string;
    customBgColor?: string;
    accentColor: string;
    gridDensity: number;
    borderOutline: boolean;
    snapActive: boolean;
}

export class ApoloSpaceWidget extends WidgetType {
    readonly height: number;
    readonly id: string;
    readonly snapshot: BoxWidgetSnapshot;

    constructor(height: number, id: string, snapshot?: BoxWidgetSnapshot) {
        super();
        this.height = height;
        this.id = id;
        const sidecarHeight = BoxRegistry.getHeight(id);
        this.snapshot = snapshot ?? {
            height: Math.max(120, sidecarHeight ?? height),
            gridVisible: BoxRegistry.isGridVisible(id),
            gridStyle: BoxRegistry.getGridStyle(id),
            bgTheme: BoxRegistry.getBgTheme(id),
            customBgColor: BoxRegistry.getCustomBgColor(id),
            accentColor: BoxRegistry.getAccentColor(id),
            gridDensity: BoxRegistry.getGridDensity(id),
            borderOutline: BoxRegistry.isBorderOutline(id),
            snapActive: BoxRegistry.isSnapActive(id),
        };
    }

    get estimatedHeight(): number {
        return Math.max(120, BoxRegistry.getHeight(this.id) ?? this.snapshot.height);
    }

    toDOM(): HTMLElement {
        const sidecarHeight = BoxRegistry.getHeight(this.id);
        const effectiveHeight = Math.max(120, sidecarHeight ?? this.snapshot.height);

        const div = document.createElement('div');
        div.className = 'apolo-space-block apolo-space-widget apolo-space';
        div.dataset.apoloSpaceId = this.id;
        div.dataset.apoloSpace = this.id;
        div.dataset.apoloHeight = String(effectiveHeight);
        div.dataset.apoloGrid = (BoxRegistry.isGridVisible(this.id) ?? this.snapshot.gridVisible) ? 'true' : 'false';
        div.dataset.apoloGridStyle = BoxRegistry.getGridStyle(this.id) ?? this.snapshot.gridStyle;
        const effectiveBgTheme = BoxRegistry.getBgTheme(this.id) ?? this.snapshot.bgTheme;
        div.dataset.apoloBgTheme = effectiveBgTheme;
        div.dataset.apoloAccent = BoxRegistry.getAccentColor(this.id) ?? this.snapshot.accentColor;
        div.dataset.apoloBorder = (BoxRegistry.isBorderOutline(this.id) ?? this.snapshot.borderOutline) ? 'true' : 'false';
        div.dataset.apoloSnap = (BoxRegistry.isSnapActive(this.id) ?? this.snapshot.snapActive) ? 'true' : 'false';
        const density = BoxRegistry.getGridDensity(this.id) ?? this.snapshot.gridDensity ?? 32;
        div.dataset.apoloGridDensity = String(density);
        const effectiveWidth = div.clientWidth || div.offsetWidth || 800;
        const stepPx = Math.round((effectiveWidth / density) * 100) / 100;
        div.style.setProperty('--apolo-grid-step', `${stepPx}px`);

        if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
            window.requestAnimationFrame(() => {
                if (div.isConnected) {
                    const actualW = div.clientWidth || div.offsetWidth || 800;
                    const updatedStep = Math.round((actualW / density) * 100) / 100;
                    div.style.setProperty('--apolo-grid-step', `${updatedStep}px`);
                }
            });
        }

        const customBg = BoxRegistry.getCustomBgColor(this.id) ?? this.snapshot.customBgColor;
        if (customBg) {
            div.style.setProperty('background-color', customBg, 'important');
        } else if (effectiveBgTheme === 'pitch-black') {
            div.style.setProperty('background-color', '#000000', 'important');
        } else if (effectiveBgTheme === 'graphite') {
            div.style.setProperty('background-color', '#27272a', 'important');
        } else if (effectiveBgTheme === 'transparent') {
            div.style.setProperty('background-color', 'transparent', 'important');
        } else {
            div.style.removeProperty('background-color');
        }
        div.style.setProperty('height', `${effectiveHeight}px`, 'important');
        div.style.setProperty('min-height', `${effectiveHeight}px`, 'important');
        div.style.setProperty('width', '100%', 'important');
        div.style.setProperty('display', 'block', 'important');
        div.style.setProperty('user-select', 'none', 'important');

        // Subtle top-right 3-dots button for space settings
        const optionsBtn = document.createElement('button');
        optionsBtn.className = 'apolo-box-options-btn clickable-icon';
        optionsBtn.type = 'button';
        optionsBtn.dataset.apoloBoxId = this.id;
        optionsBtn.setAttribute('aria-label', 'Opciones del espacio');
        optionsBtn.appendChild(createDotsIcon());
        div.appendChild(optionsBtn);

        // 44px touch-target bottom resize handle (strictly for vertical dragging)
        const handle = document.createElement('div');
        handle.className = 'apolo-box-handle';
        handle.dataset.apoloHandleId = this.id;
        handle.setAttribute('role', 'button');
        handle.setAttribute('aria-label', 'Redimensionar caja de dibujo');

        const bar = document.createElement('div');
        bar.className = 'apolo-box-handle-bar';

        handle.appendChild(bar);
        div.appendChild(handle);

        return div;
    }

    updateDOM(dom: HTMLElement): boolean {
        const effectiveHeight = this.snapshot.height;
        dom.style.setProperty('height', `${effectiveHeight}px`, 'important');
        dom.style.setProperty('min-height', `${effectiveHeight}px`, 'important');
        dom.dataset.apoloHeight = String(effectiveHeight);
        dom.dataset.apoloGrid = this.snapshot.gridVisible ? 'true' : 'false';
        const effectiveBgTheme = (this.snapshot.bgTheme as BoxBgTheme) || BoxRegistry.getBgTheme(this.id);
        dom.dataset.apoloBgTheme = effectiveBgTheme;
        dom.dataset.apoloAccent = this.snapshot.accentColor;
        dom.dataset.apoloBorder = this.snapshot.borderOutline ? 'true' : 'false';
        dom.dataset.apoloSnap = this.snapshot.snapActive ? 'true' : 'false';
        const density = this.snapshot.gridDensity ?? BoxRegistry.getGridDensity(this.id) ?? 32;
        dom.dataset.apoloGridDensity = String(density);
        const effectiveWidth = dom.clientWidth || dom.offsetWidth || 800;
        const stepPx = Math.round((effectiveWidth / density) * 100) / 100;
        dom.style.setProperty('--apolo-grid-step', `${stepPx}px`);

        if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
            window.requestAnimationFrame(() => {
                if (dom.isConnected) {
                    const actualW = dom.clientWidth || dom.offsetWidth || 800;
                    const updatedStep = Math.round((actualW / density) * 100) / 100;
                    dom.style.setProperty('--apolo-grid-step', `${updatedStep}px`);
                }
            });
        }

        const customBg = this.snapshot.customBgColor ?? BoxRegistry.getCustomBgColor(this.id);
        if (customBg) {
            dom.style.setProperty('background-color', customBg, 'important');
        } else if (effectiveBgTheme === 'pitch-black') {
            dom.style.setProperty('background-color', '#000000', 'important');
        } else if (effectiveBgTheme === 'graphite') {
            dom.style.setProperty('background-color', '#27272a', 'important');
        } else if (effectiveBgTheme === 'transparent') {
            dom.style.setProperty('background-color', 'transparent', 'important');
        } else {
            dom.style.removeProperty('background-color');
        }
        return true;
    }

    ignoreEvent(): boolean {
        return true;
    }

    eq(other: ApoloSpaceWidget): boolean {
        return (
            this.id === other.id &&
            this.snapshot.height === other.snapshot.height &&
            this.snapshot.gridVisible === other.snapshot.gridVisible &&
            this.snapshot.gridStyle === other.snapshot.gridStyle &&
            this.snapshot.bgTheme === other.snapshot.bgTheme &&
            this.snapshot.customBgColor === other.snapshot.customBgColor &&
            this.snapshot.accentColor === other.snapshot.accentColor &&
            this.snapshot.gridDensity === other.snapshot.gridDensity &&
            this.snapshot.borderOutline === other.snapshot.borderOutline &&
            this.snapshot.snapActive === other.snapshot.snapActive
        );
    }
}
