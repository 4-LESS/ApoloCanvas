import type { BoxAccentColor, BoxBgTheme, BoxGridStyle } from '../core/types.ts';
import {
    calculateAnchorPosition,
    applyPopoverPosition,
    PopoverController,
    type PopoverInstance,
} from './kit/index.ts';

export interface BoxMenuCallbacks {
    onSetGridStyle: (boxId: string, style: BoxGridStyle) => void;
    onSetGridDensity: (boxId: string, density: number) => void;
    onSetAccentColor: (boxId: string, accent: BoxAccentColor) => void;
    onFitHeight: (boxId: string) => void;
    onClearContent: (boxId: string) => void;
    onDeleteBox: (boxId: string) => void;
    onSetBgTheme?: (boxId: string, theme: BoxBgTheme) => void;
    onToggleBorderOutline?: (boxId: string, outline: boolean) => void;
    onExportSvg?: (boxId: string) => void;
    onFullscreen?: (boxId: string) => void;
}

export interface BoxMenuState {
    focused?: boolean;
    gridStyle: BoxGridStyle;
    gridDensity: number;
    accentColor?: BoxAccentColor;
    bgTheme?: BoxBgTheme;
    customBgColor?: string;
    borderOutline?: boolean;
}

const GRID_STYLES: Array<{ id: BoxGridStyle; label: string }> = [
    { id: 'dots', label: 'Puntos' },
    { id: 'grid', label: 'Cuadrícula' },
    { id: 'ruled', label: 'Rayas' },
    { id: 'none', label: 'En blanco' },
];

const GRID_DENSITIES: Array<{ density: number; label: string }> = [
    { density: 40, label: 'Fina' },
    { density: 32, label: 'Normal' },
    { density: 24, label: 'Amplia' },
];

const ACCENT_COLORS: Array<{ id: BoxAccentColor; label: string; color: string }> = [
    { id: 'purple', label: 'Morado', color: '#a98bff' },
    { id: 'blue', label: 'Azul', color: '#3b82f6' },
    { id: 'emerald', label: 'Esmeralda', color: '#10b981' },
    { id: 'amber', label: 'Ámbar', color: '#f59e0b' },
    { id: 'coral', label: 'Coral', color: '#f43f5e' },
    { id: 'neutral', label: 'Neutro', color: '#6b7280' },
];

function createDotsSvg(): SVGSVGElement {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '20');
    svg.setAttribute('height', '20');
    svg.setAttribute('fill', 'currentColor');
    const coords = [
        [6, 6], [12, 6], [18, 6],
        [6, 12], [12, 12], [18, 12],
        [6, 18], [12, 18], [18, 18],
    ];
    for (const [cx, cy] of coords) {
        const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        circle.setAttribute('cx', String(cx));
        circle.setAttribute('cy', String(cy));
        circle.setAttribute('r', '1.6');
        svg.appendChild(circle);
    }
    return svg;
}

function createGridSvg(): SVGSVGElement {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '20');
    svg.setAttribute('height', '20');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.8');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    rect.setAttribute('x', '3');
    rect.setAttribute('y', '3');
    rect.setAttribute('width', '18');
    rect.setAttribute('height', '18');
    rect.setAttribute('rx', '2');
    svg.appendChild(rect);
    const lines = [
        [9, 3, 9, 21],
        [15, 3, 15, 21],
        [3, 9, 21, 9],
        [3, 15, 21, 15],
    ];
    for (const [x1, y1, x2, y2] of lines) {
        const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
        line.setAttribute('x1', String(x1));
        line.setAttribute('y1', String(y1));
        line.setAttribute('x2', String(x2));
        line.setAttribute('y2', String(y2));
        svg.appendChild(line);
    }
    return svg;
}

function createRuledSvg(): SVGSVGElement {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '20');
    svg.setAttribute('height', '20');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    const yValues = [7, 12, 17];
    for (const y of yValues) {
        const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
        line.setAttribute('x1', '4');
        line.setAttribute('y1', String(y));
        line.setAttribute('x2', '20');
        line.setAttribute('y2', String(y));
        svg.appendChild(line);
    }
    return svg;
}

function createBlankSvg(): SVGSVGElement {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '20');
    svg.setAttribute('height', '20');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    rect.setAttribute('x', '4');
    rect.setAttribute('y', '4');
    rect.setAttribute('width', '16');
    rect.setAttribute('height', '16');
    rect.setAttribute('rx', '4');
    svg.appendChild(rect);
    return svg;
}

function createCloseSvg(): SVGSVGElement {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '14');
    svg.setAttribute('height', '14');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2.5');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    const p1 = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    p1.setAttribute('x1', '18');
    p1.setAttribute('y1', '6');
    p1.setAttribute('x2', '6');
    p1.setAttribute('y2', '18');
    const p2 = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    p2.setAttribute('x1', '6');
    p2.setAttribute('y1', '6');
    p2.setAttribute('x2', '18');
    p2.setAttribute('y2', '18');
    svg.append(p1, p2);
    return svg;
}

function createCompressSvg(): SVGSVGElement {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '18');
    svg.setAttribute('height', '18');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    const p1 = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p1.setAttribute('d', 'M12 3v6m-3-3l3 3 3-3');
    const p2 = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p2.setAttribute('d', 'M12 21v-6m-3 3l3-3 3 3');
    const p3 = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p3.setAttribute('d', 'M4 12h16');
    svg.append(p1, p2, p3);
    return svg;
}

function createEraserSvg(): SVGSVGElement {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '18');
    svg.setAttribute('height', '18');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M19 19H8l-5-5a2.8 2.8 0 010-4l7-7a2.8 2.8 0 014 0l6 6a2.8 2.8 0 010 4l-4 4 M6 12l8 8');
    svg.appendChild(path);
    return svg;
}

function createTrashSvg(): SVGSVGElement {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '18');
    svg.setAttribute('height', '18');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16');
    svg.appendChild(path);
    return svg;
}

function createDensityDenseSvg(): SVGSVGElement {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '18');
    svg.setAttribute('height', '18');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.8');
    svg.setAttribute('stroke-linecap', 'round');
    for (const y of [6, 10, 14, 18]) {
        const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
        line.setAttribute('x1', '4');
        line.setAttribute('y1', String(y));
        line.setAttribute('x2', '20');
        line.setAttribute('y2', String(y));
        svg.appendChild(line);
    }
    return svg;
}

function createDensityMediumSvg(): SVGSVGElement {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '18');
    svg.setAttribute('height', '18');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.8');
    svg.setAttribute('stroke-linecap', 'round');
    for (const y of [6, 12, 18]) {
        const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
        line.setAttribute('x1', '4');
        line.setAttribute('y1', String(y));
        line.setAttribute('x2', '20');
        line.setAttribute('y2', String(y));
        svg.appendChild(line);
    }
    return svg;
}

function createDensitySparseSvg(): SVGSVGElement {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '18');
    svg.setAttribute('height', '18');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.8');
    svg.setAttribute('stroke-linecap', 'round');
    for (const y of [8, 16]) {
        const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
        line.setAttribute('x1', '4');
        line.setAttribute('y1', String(y));
        line.setAttribute('x2', '20');
        line.setAttribute('y2', String(y));
        svg.appendChild(line);
    }
    return svg;
}

/**
 * Visual floating inspector panel for drawing boxes.
 * Opens exclusively via the top-right 3-dots button (.apolo-box-options-btn).
 * Adheres to UI Kit architecture with PopoverShell styling and smart anchor positioning.
 */
export class BoxMenu implements PopoverInstance {
    readonly container: HTMLElement;
    private currentBoxId = '';
    private currentState: BoxMenuState | null = null;
    private callbacks: BoxMenuCallbacks;
    private popoverController?: PopoverController;
    private openedAt = 0;

    constructor(
        callbacks: BoxMenuCallbacks,
        parent: HTMLElement = document.body,
        popoverController?: PopoverController,
    ) {
        this.callbacks = callbacks;
        this.popoverController = popoverController;

        this.container = document.createElement('div');
        this.container.className = 'apolo-ui apolo-box-menu-container apolo-popover-panel apolo-popover-shell';
        this.container.hidden = true;
        this.container.style.display = 'none';
        this.container.setAttribute('role', 'dialog');
        this.container.setAttribute('aria-label', 'Espacio de dibujo');

        // Prevent pointer/touch inside menu from bubbling to canvas or closing prematurely
        this.container.addEventListener('pointerdown', e => e.stopPropagation());
        this.container.addEventListener('touchstart', e => e.stopPropagation());

        parent.appendChild(this.container);

        // Window capture listeners for reliable dismiss
        window.addEventListener('pointerdown', this.onOutsidePointerDown, { capture: true });
        window.addEventListener('touchstart', this.onOutsideTouchStart, { capture: true });
        window.addEventListener('keydown', this.onKeyDown);
    }

    private getEventCoords(e: Event): { x: number; y: number } | null {
        const pe = e as PointerEvent;
        if (typeof pe.clientX === 'number' && typeof pe.clientY === 'number') {
            return { x: pe.clientX, y: pe.clientY };
        }
        const te = e as TouchEvent;
        const touch = te.touches?.[0] ?? te.changedTouches?.[0];
        if (touch && typeof touch.clientX === 'number' && typeof touch.clientY === 'number') {
            return { x: touch.clientX, y: touch.clientY };
        }
        return null;
    }

    private isEventInsideMenu(e: Event): boolean {
        if (e.target && this.container.contains(e.target as Node)) {
            return true;
        }
        if (typeof (e as any).composedPath === 'function') {
            const path = (e as any).composedPath();
            if (Array.isArray(path) && path.includes(this.container)) {
                return true;
            }
        }
        const coords = this.getEventCoords(e);
        if (coords && typeof document !== 'undefined' && typeof document.elementsFromPoint === 'function') {
            const els = document.elementsFromPoint(coords.x, coords.y);
            if (els.some(el => el === this.container || this.container.contains(el))) {
                return true;
            }
        }
        return false;
    }

    private isEventOnOptionsBtn(e: Event): boolean {
        const targetEl = (e.target && typeof (e.target as any).closest === 'function') ? (e.target as Element) : null;
        if (targetEl?.closest?.('.apolo-box-options-btn, .apolo-focus-settings')) {
            return true;
        }
        const coords = this.getEventCoords(e);
        if (coords && typeof document !== 'undefined') {
            if (typeof document.elementsFromPoint === 'function') {
                const els = document.elementsFromPoint(coords.x, coords.y);
                if (els.some(el => el.classList?.contains('apolo-box-options-btn') || Boolean((el as Element).closest?.('.apolo-box-options-btn')))) {
                    return true;
                }
            }
            if (typeof document.querySelectorAll === 'function') {
                const buttons = document.querySelectorAll<HTMLElement>('.apolo-box-options-btn');
                const tolerance = 8;
                for (let i = 0; i < buttons.length; i++) {
                    const rect = buttons[i].getBoundingClientRect();
                    if (rect.width === 0 && rect.height === 0) continue;
                    if (
                        coords.x >= rect.left - tolerance &&
                        coords.x <= rect.right + tolerance &&
                        coords.y >= rect.top - tolerance &&
                        coords.y <= rect.bottom + tolerance
                    ) {
                        return true;
                    }
                }
            }
        }
        return false;
    }

    private readonly onOutsidePointerDown = (e: PointerEvent): void => {
        if (!this.isOpen()) return;
        if (e.isPrimary === false) return;
        if (this.isEventInsideMenu(e) || this.isEventOnOptionsBtn(e)) {
            return;
        }
        this.hide();
    };

    private readonly onOutsideTouchStart = (e: TouchEvent): void => {
        if (!this.isOpen()) return;
        if (Date.now() - this.openedAt < 300) {
            return;
        }
        if (this.isEventInsideMenu(e) || this.isEventOnOptionsBtn(e)) {
            return;
        }
        this.hide();
    };

    private readonly onKeyDown = (e: KeyboardEvent): void => {
        if (this.isOpen() && e.key === 'Escape') {
            this.hide();
        }
    };

    isOpen(): boolean {
        return !this.container.hidden && this.container.style.display !== 'none';
    }

    get boxId(): string {
        return this.currentBoxId;
    }

    show(boxId: string, anchorRect: DOMRect, state: BoxMenuState): void {
        this.openedAt = Date.now();
        this.currentBoxId = boxId;
        this.currentState = { ...state };
        this.render(this.currentState);

        const pos = calculateAnchorPosition({
            anchorRect,
            popoverSize: { width: 288, height: 295 },
            preferredPlacement: 'bottom',
            horizontalAlignment: 'right',
            offset: 6,
            padding: 8,
        });

        applyPopoverPosition(this.container, pos);
        this.container.style.display = 'flex';
        this.container.hidden = false;

        if (this.popoverController) {
            this.popoverController.open(this);
        }
    }

    hide(): void {
        this.container.hidden = true;
        this.container.style.display = 'none';
        this.currentBoxId = '';
        this.currentState = null;

        if (this.popoverController) {
            this.popoverController.close(this);
        }
    }

    destroy(): void {
        window.removeEventListener('pointerdown', this.onOutsidePointerDown, { capture: true });
        window.removeEventListener('touchstart', this.onOutsideTouchStart, { capture: true });
        window.removeEventListener('keydown', this.onKeyDown);
        this.container.remove();
    }

    private bindButtonAction(btn: HTMLButtonElement, action: () => void): void {
        let lastInvokedAt = 0;
        const invoke = (e: Event): void => {
            e.stopPropagation?.();
            const now = Date.now();
            if (now - lastInvokedAt < 250) return;
            lastInvokedAt = now;
            this.openedAt = now;
            action();
        };
        btn.addEventListener('pointerup', (e: PointerEvent) => {
            if (e.button !== undefined && e.button !== 0) return;
            e.preventDefault?.();
            invoke(e);
        });
        btn.addEventListener('click', (e: MouseEvent) => {
            e.preventDefault?.();
            invoke(e);
        });
        btn.addEventListener('keydown', (e: KeyboardEvent) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault?.();
                invoke(e);
            }
        });
    }

    private render(state: BoxMenuState): void {
        this.container.replaceChildren();

        // 1. Header (Close Button only, title "Espacio" removed)
        const header = document.createElement('div');
        header.className = 'apolo-box-menu-header';

        const closeBtn = document.createElement('button');
        closeBtn.className = 'apolo-box-menu-close';
        closeBtn.type = 'button';
        closeBtn.setAttribute('aria-label', 'Cerrar');
        closeBtn.title = 'Cerrar';
        closeBtn.appendChild(createCloseSvg());

        const handleClose = (e: Event): void => {
            e.stopPropagation();
            e.preventDefault();
            this.hide();
        };
        closeBtn.addEventListener('pointerdown', handleClose);
        closeBtn.addEventListener('click', handleClose);
        closeBtn.addEventListener('touchend', handleClose);

        header.appendChild(closeBtn);
        this.container.appendChild(header);

        // 2. Section: Fondo (4 Visual Cards: Dots, Grid, Ruled, Blank)
        const fondoSection = document.createElement('div');
        fondoSection.className = 'apolo-box-menu-section';

        const fondoLabel = document.createElement('span');
        fondoLabel.className = 'apolo-box-menu-section-label apolo-section-label';
        fondoLabel.textContent = 'Fondo';
        fondoSection.appendChild(fondoLabel);

        const fondoGrid = document.createElement('div');
        fondoGrid.className = 'apolo-box-menu-grid-tiles';
        fondoGrid.setAttribute('role', 'radiogroup');
        fondoGrid.setAttribute('aria-label', 'Estilo de cuadrícula de fondo');

        for (const s of GRID_STYLES) {
            const btn = document.createElement('button');
            const isActive = state.gridStyle === s.id;
            btn.className = `apolo-box-menu-tile${isActive ? ' is-active' : ''}`;
            btn.type = 'button';
            btn.setAttribute('role', 'radio');
            btn.setAttribute('aria-checked', String(isActive));
            btn.setAttribute('aria-label', s.label);
            btn.title = s.label;

            if (s.id === 'dots') btn.appendChild(createDotsSvg());
            else if (s.id === 'grid') btn.appendChild(createGridSvg());
            else if (s.id === 'ruled') btn.appendChild(createRuledSvg());
            else btn.appendChild(createBlankSvg());

            this.bindButtonAction(btn, () => {
                state.gridStyle = s.id;
                this.callbacks.onSetGridStyle(this.currentBoxId, s.id);
                this.render(state);
            });
            fondoGrid.appendChild(btn);
        }
        fondoSection.appendChild(fondoGrid);
        this.container.appendChild(fondoSection);

        // 3. Section: Espaciado (Single row with label on left, graphical segmented pill on right)
        const espaciadoRow = document.createElement('div');
        espaciadoRow.className = 'apolo-box-menu-espaciado-row';
        if (state.gridStyle === 'none') {
            espaciadoRow.classList.add('is-disabled');
        }

        const espaciadoLabel = document.createElement('span');
        espaciadoLabel.className = 'apolo-box-menu-section-label apolo-section-label';
        espaciadoLabel.textContent = 'Espaciado';
        espaciadoRow.appendChild(espaciadoLabel);

        const segmentedContainer = document.createElement('div');
        segmentedContainer.className = 'apolo-box-menu-segmented';
        segmentedContainer.setAttribute('role', 'radiogroup');
        segmentedContainer.setAttribute('aria-label', 'Espaciado de cuadrícula');

        for (const d of GRID_DENSITIES) {
            const btn = document.createElement('button');
            const isActive = Math.abs((state.gridDensity || 32) - d.density) < 4;
            btn.className = `apolo-box-menu-seg-btn${isActive ? ' is-active' : ''}`;
            btn.type = 'button';
            btn.setAttribute('role', 'radio');
            btn.setAttribute('aria-checked', String(isActive));
            btn.setAttribute('aria-label', `Espaciado ${d.label}`);
            btn.title = d.label;

            if (d.density === 40) {
                btn.appendChild(createDensityDenseSvg());
            } else if (d.density === 32) {
                btn.appendChild(createDensityMediumSvg());
            } else {
                btn.appendChild(createDensitySparseSvg());
            }

            this.bindButtonAction(btn, () => {
                state.gridDensity = d.density;
                this.callbacks.onSetGridDensity(this.currentBoxId, d.density);
                this.render(state);
            });
            segmentedContainer.appendChild(btn);
        }
        espaciadoRow.appendChild(segmentedContainer);
        this.container.appendChild(espaciadoRow);

        // 4. Section: Acento lateral (Label + Circular Color Swatches)
        const accentSection = document.createElement('div');
        accentSection.className = 'apolo-box-menu-section';

        const accentLabel = document.createElement('span');
        accentLabel.className = 'apolo-box-menu-section-label apolo-section-label';
        accentLabel.textContent = 'Acento lateral';
        accentSection.appendChild(accentLabel);

        const swatchesRow = document.createElement('div');
        swatchesRow.className = 'apolo-box-menu-swatches';
        swatchesRow.setAttribute('role', 'radiogroup');
        swatchesRow.setAttribute('aria-label', 'Color de acento lateral');

        for (const a of ACCENT_COLORS) {
            const btn = document.createElement('button');
            const isActive = (state.accentColor || 'purple') === a.id;
            btn.className = `apolo-box-menu-swatch${isActive ? ' is-active' : ''}`;
            btn.type = 'button';
            btn.title = a.label;
            btn.setAttribute('role', 'radio');
            btn.setAttribute('aria-checked', String(isActive));
            btn.setAttribute('aria-label', a.label);
            if (typeof btn.style?.setProperty === 'function') {
                btn.style.setProperty('--swatch-color', a.color);
            }
            btn.style.backgroundColor = a.color;

            const inner = document.createElement('span');
            inner.className = 'popover-swatch-inner';
            inner.style.backgroundColor = a.color;
            btn.appendChild(inner);

            this.bindButtonAction(btn, () => {
                state.accentColor = a.id;
                this.callbacks.onSetAccentColor(this.currentBoxId, a.id);
                this.render(state);
            });
            swatchesRow.appendChild(btn);
        }
        accentSection.appendChild(swatchesRow);
        this.container.appendChild(accentSection);

        // 5. Section: Bottom Action Row (3 Graphical Icon Buttons: Ajustar altura, Limpiar trazos, Eliminar)
        const actionsRow = document.createElement('div');
        actionsRow.className = 'apolo-box-menu-actions';

        // Action 1: Ajustar altura
        const fitBtn = document.createElement('button');
        fitBtn.className = 'apolo-box-menu-action-btn';
        fitBtn.type = 'button';
        fitBtn.title = 'Ajustar altura';
        fitBtn.setAttribute('aria-label', 'Ajustar altura de la caja');
        fitBtn.appendChild(createCompressSvg());
        this.bindButtonAction(fitBtn, () => {
            const id = this.currentBoxId;
            this.callbacks.onFitHeight(id);
            this.hide();
        });
        actionsRow.appendChild(fitBtn);

        if (this.callbacks.onFullscreen && !state.focused) {
            const fsBtn = document.createElement('button');
            fsBtn.className = 'apolo-box-menu-action-btn';
            fsBtn.type = 'button';
            fsBtn.title = 'Pantalla completa';
            fsBtn.setAttribute('aria-label', 'Abrir caja en pantalla completa');
            fsBtn.textContent = '⛶';
            this.bindButtonAction(fsBtn, () => {
                const id = this.currentBoxId;
                this.hide();
                this.callbacks.onFullscreen?.(id);
            });
            actionsRow.appendChild(fsBtn);
        }

        // Action 2: Limpiar trazos
        const clearBtn = document.createElement('button');
        clearBtn.className = 'apolo-box-menu-action-btn';
        clearBtn.type = 'button';
        clearBtn.title = 'Limpiar trazos';
        clearBtn.setAttribute('aria-label', 'Limpiar trazos de la caja');
        clearBtn.appendChild(createEraserSvg());
        this.bindButtonAction(clearBtn, () => {
            const id = this.currentBoxId;
            this.callbacks.onClearContent(id);
            this.hide();
        });
        actionsRow.appendChild(clearBtn);

        // Action 3: Eliminar (Danger)
        const delBtn = document.createElement('button');
        delBtn.className = 'apolo-box-menu-action-btn is-danger';
        delBtn.type = 'button';
        delBtn.title = 'Eliminar';
        delBtn.setAttribute('aria-label', 'Eliminar espacio de dibujo');
        delBtn.appendChild(createTrashSvg());
        this.bindButtonAction(delBtn, () => {
            const id = this.currentBoxId;
            this.callbacks.onDeleteBox(id);
            this.hide();
        });
        if (!state.focused) actionsRow.appendChild(delBtn);

        this.container.appendChild(actionsRow);
    }
}
