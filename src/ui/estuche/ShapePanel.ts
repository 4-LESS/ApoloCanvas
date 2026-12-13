import type { ShapeType, StrokePattern, ShapeFillPattern, WorkspaceColorCarousels, ColorCarouselContextState } from '../../core/types.ts';
import { cloneColorCarousels } from '../../core/types.ts';
import { getShapePlugin, listShapePlugins } from '../../engine/shapes/index.ts';
import { ICONS, createFillGlyph, createSvg, createSwatchCircleButton, setAccessibleTooltip, bindTapOrClick } from '../theme.ts';
import { SliderControl } from '../kit/index.ts';
import { ColorPickerPopover } from '../popover/ColorPickerPopover.ts';
import type { ToolEstucheState, ToolEstucheCallbacks } from '../ToolEstuche.ts';

const SHAPES_PER_PAGE = 5;

interface ShapeSelectorItem {
    type: ShapeType;
    label: string;
    iconD: string;
    pageTitle?: string;
}

const BASE_SHAPE_ITEMS: ShapeSelectorItem[] = [
    { type: 'line', label: 'Línea', iconD: ICONS.shapes.line },
    { type: 'arrow', label: 'Flecha', iconD: ICONS.shapes.arrow },
    { type: 'rect', label: 'Rectángulo', iconD: ICONS.shapes.rect },
    { type: 'ellipse', label: 'Círculo', iconD: ICONS.shapes.circle },
    { type: 'triangle', label: 'Triángulo', iconD: ICONS.shapes.triangle },
];

const SHAPE_PAGE_GROUPS: ReadonlyArray<{
    title: string;
    match: (plugin: ReturnType<typeof getShapePlugin>) => boolean;
}> = [
    {
        title: 'Formas extendidas',
        match: (p) => !p.category || p.category === 'geometric',
    },
    {
        title: 'Circuitos básicos',
        match: (p) => p.category === 'electrical-basic',
    },
    {
        title: 'Transistores',
        match: (p) => p.category === 'electrical-transistor',
    },
    {
        title: 'Puertas lógicas',
        match: (p) => p.category === 'electrical-logic',
    },
];

/** Page 1 holds base shapes; subsequent pages group extended geometric, electrical, transistor, and logic-gate symbols (5 per page). */
function buildShapeSelectorPages(): ShapeSelectorItem[][] {
    const basePlugins = new Set(BASE_SHAPE_ITEMS.map(item => getShapePlugin(item.type)));
    const extendedPlugins = listShapePlugins().filter(plugin => !basePlugins.has(plugin));
    const pages: ShapeSelectorItem[][] = [BASE_SHAPE_ITEMS];

    for (const group of SHAPE_PAGE_GROUPS) {
        const items: ShapeSelectorItem[] = extendedPlugins
            .filter(group.match)
            .map(plugin => ({
                type: plugin.id,
                label: plugin.name,
                iconD: plugin.iconSvgPaths.length > 0 ? plugin.iconSvgPaths.join(' ') : ICONS.shapes.rect,
                pageTitle: group.title,
            }));
        for (let i = 0; i < items.length; i += SHAPES_PER_PAGE) {
            pages.push(items.slice(i, i + SHAPES_PER_PAGE));
        }
    }
    return pages;
}

interface ShapePanelHost {
    readonly bodyEl: HTMLElement;
    readonly state: ToolEstucheState;
    readonly callbacks: ToolEstucheCallbacks;
    createPaletteSection(): HTMLElement;
    readonly container: HTMLElement;
    pushRecentColorForContext(key: 'pen' | 'highlighter' | 'shapeStroke' | 'shapeFill', hex: string, opacity?: number): boolean;
    readonly colorCarousels: WorkspaceColorCarousels;
    getShapeFillContext(): ColorCarouselContextState;
    readonly currentAnchorEl: HTMLElement | null;
    readonly colorPicker: ColorPickerPopover;
    toUnitOpacity(opacity: number | undefined, fallbackUnit: number): number;
    getContextRecentHexes(key: 'pen' | 'highlighter' | 'shapeStroke' | 'shapeFill'): string[];
}

export class ShapePanel {
    private readonly host: ShapePanelHost;

    constructor(host: ShapePanelHost) {
        this.host = host;
    }

    shapeButtons: Map<string, HTMLElement> = new Map();
    private shapeCarouselEl?: HTMLElement;
    private shapePagerEl?: HTMLElement;
    private shapePageCount = 1;
    private shapePageIndex = 0;
    widthSliderControl?: SliderControl;
    private shapeLineBtn?: HTMLElement;
    private shapeFillBtn?: HTMLElement;
    private shapeRegularizeBtn?: HTMLElement;
    private shapeContextTray?: HTMLElement;
    private shapeLineTray?: HTMLElement;
    private shapeFillTray?: HTMLElement;
    shapeOpenTray: 'line' | 'fill' | '' = '';
    private shapeLineGlyphContainer?: HTMLElement;
    private shapeFillGlyphContainer?: HTMLElement;
    private shapeLineOptionButtons: Map<StrokePattern, HTMLElement> = new Map();
    private shapeFillPatternButtons: Map<ShapeFillPattern | 'off', HTMLElement> = new Map();
    private shapeFillDetailEl?: HTMLElement;
    private shapeDensitySlider?: SliderControl;
    private shapeDensitySection?: HTMLElement;
    private shapeSubFillRowEl?: HTMLElement;
    private shapeSubFillButtons: Map<string, HTMLElement> = new Map();

    renderShapeContent(): void {
        this.shapeButtons.clear();
        this.shapeLineOptionButtons.clear();
        this.shapeFillPatternButtons.clear();
        this.shapeSubFillButtons.clear();
        this.shapeOpenTray = '';

        // 1. Carrusel paginado de 5 columnas (página 1: formas base; páginas 2..N: formas extendidas)
        const pages = buildShapeSelectorPages();
        this.shapePageCount = pages.length;
        this.shapePageIndex = Math.max(0, pages.findIndex(page => page.some(s => this.isShapeTypeActive(s.type))));

        const carouselWrap = document.createElement('div');
        carouselWrap.className = 'shape-carousel-wrap';

        const carousel = document.createElement('div');
        carousel.className = pages.length > 1 ? 'shape-carousel' : 'shape-carousel is-single-page';
        this.shapeCarouselEl = carousel;

        pages.forEach((page, pIdx) => {
            const pageEl = document.createElement('div');
            pageEl.className = pIdx === 0 ? 'shape-page shape-grid shape-grid-selector' : 'shape-page';
            pageEl.setAttribute('role', 'radiogroup');
            const pageLabel = pIdx === 0
                ? 'Formas base'
                : page[0]?.pageTitle ?? `Formas extendidas, página ${pIdx + 1}`;
            pageEl.setAttribute('aria-label', pageLabel);
            for (const item of page) {
                pageEl.appendChild(this.createShapeButton(item));
            }
            for (let j = page.length; j < SHAPES_PER_PAGE; j++) {
                const spacer = document.createElement('span');
                spacer.className = 'shape-slot-empty';
                spacer.setAttribute('aria-hidden', 'true');
                pageEl.appendChild(spacer);
            }
            carousel.appendChild(pageEl);
        });

        carousel.addEventListener('scroll', () => {
            const idx = Math.round(carousel.scrollLeft / Math.max(1, carousel.clientWidth));
            const clamped = Math.max(0, Math.min(this.shapePageCount - 1, idx));
            if (clamped !== this.shapePageIndex) {
                this.shapePageIndex = clamped;
                this.updateShapePager();
            }
        }, { passive: true });

        carouselWrap.appendChild(carousel);
        this.shapePagerEl = undefined;
        if (pages.length > 1) {
            const pager = document.createElement('nav');
            pager.className = 'pager shape-pager';
            pager.setAttribute('aria-label', 'Páginas de formas');
            this.shapePagerEl = pager;
            carouselWrap.appendChild(pager);
            this.updateShapePager();
        }
        this.host.bodyEl.appendChild(carouselWrap);

        if (this.shapePageIndex > 0) {
            const target = this.shapePageIndex;
            requestAnimationFrame(() => {
                carousel.scrollLeft = target * carousel.clientWidth;
            });
        }

        // 2. Slider de grosor (1–12) con pista punteada
        this.widthSliderControl = new SliderControl({
            min: 1,
            max: 12,
            step: 0.5,
            value: this.host.state.width,
            variant: 'default',
            ariaLabel: 'Grosor de trazo',
            onChange: (val) => {
                this.host.state.width = val;
                this.host.callbacks.onChangeWidth(val);
            },
        });
        this.widthSliderControl.element.classList.add('shape-width-row');
        this.host.bodyEl.appendChild(this.widthSliderControl.element);

        // 3. Barra de 3 controles [Línea ▾] [Relleno ▾] [1:1] + bandeja contextual plegable
        const controls = document.createElement('div');
        controls.className = 'shape-controls';

        const bar = document.createElement('div');
        bar.className = 'prop-bar';
        bar.setAttribute('role', 'toolbar');
        bar.setAttribute('aria-label', 'Propiedades de la forma');

        const lineBtn = this.createPropButton('line', 'Tipo de línea');
        this.shapeLineGlyphContainer = document.createElement('span');
        this.shapeLineGlyphContainer.className = 'prop-glyph';
        lineBtn.appendChild(this.shapeLineGlyphContainer);
        bindTapOrClick(lineBtn, () => this.toggleShapeTray('line'));
        this.shapeLineBtn = lineBtn;

        const fillBtn = this.createPropButton('fill', 'Relleno de forma');
        this.shapeFillGlyphContainer = document.createElement('span');
        this.shapeFillGlyphContainer.className = 'prop-glyph';
        fillBtn.appendChild(this.shapeFillGlyphContainer);
        bindTapOrClick(fillBtn, () => {
            if (!this.isActiveShapeClosed()) return;
            this.toggleShapeTray('fill');
        });
        this.shapeFillBtn = fillBtn;

        const ratioBtn = this.createPropButton('ratio', 'Formas perfectas (1:1 / 45°)');
        ratioBtn.appendChild(createSvg(ICONS.ratio, { size: 19, strokeWidth: 1.8 }));
        bindTapOrClick(ratioBtn, () => {
            this.host.state.regularize = !this.host.state.regularize;
            this.updateShapeRegularizeVisual();
            this.host.callbacks.onToggleRegularize?.(this.host.state.regularize);
        });
        this.shapeRegularizeBtn = ratioBtn;

        bar.append(lineBtn, fillBtn, ratioBtn);

        const dividerTop = document.createElement('div');
        dividerTop.className = 'shape-divider shape-divider-top';

        const tray = document.createElement('div');
        tray.className = 'context-tray';
        tray.hidden = true;
        this.shapeContextTray = tray;

        const inner = document.createElement('div');
        inner.className = 'context-tray-inner';
        const dividerBottom = document.createElement('div');
        dividerBottom.className = 'shape-divider shape-divider-bottom';

        inner.append(this.createLineTraySection(), this.createFillTraySection(), dividerBottom);
        tray.appendChild(inner);

        controls.append(bar, dividerTop, tray);
        this.host.bodyEl.appendChild(controls);

        this.updateShapeButtonsVisual();
        this.updateShapeLineVisual();
        this.updateShapeRegularizeVisual();
        this.updateShapeFillGlyphs();
        this.updateShapeFillAvailability();
        this.syncShapeTrayVisual();

        // 4. Fila única de color del trazo con '+' y pager con reloj
        this.host.bodyEl.appendChild(this.host.createPaletteSection());
    }

    private createShapeButton(item: ShapeSelectorItem): HTMLButtonElement {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'shape-btn shape-grid-btn';
        btn.style.touchAction = 'manipulation';
        btn.style.position = 'relative';
        btn.style.zIndex = '2';
        btn.setAttribute('role', 'radio');
        btn.setAttribute('data-s', item.type);
        setAccessibleTooltip(btn, item.label);
        btn.appendChild(createSvg(item.iconD, { size: 20, strokeWidth: 1.8 }));

        let downPos: { x: number; y: number; time: number } | null = null;
        let isDragging = false;
        let initialScroll = 0;
        let lastTriggerTime = 0;

        const triggerSelect = () => {
            const now = Date.now();
            if (now - lastTriggerTime < 300) return;
            lastTriggerTime = now;
            this.host.state.shapeType = item.type;
            this.updateShapeButtonsVisual();
            this.updateShapeFillAvailability();
            this.host.callbacks.onSelectShapeType(item.type);
            try {
                btn.blur();
            } catch {}
        };

        btn.addEventListener('pointerdown', (e: PointerEvent) => {
            if (typeof e.button === 'number' && e.button !== 0 && e.button !== -1) return;
            downPos = { x: e.clientX, y: e.clientY, time: Date.now() };
            initialScroll = this.shapeCarouselEl?.scrollLeft ?? 0;
            isDragging = false;
        });

        btn.addEventListener('pointermove', (e: PointerEvent) => {
            if (!downPos) return;
            const dx = e.clientX - downPos.x;
            if (Math.abs(dx) > 8 || isDragging) {
                isDragging = true;
                if (this.shapeCarouselEl) {
                    this.shapeCarouselEl.scrollLeft = initialScroll - dx;
                }
            }
        });

        const onPointerEnd = (e: PointerEvent) => {
            if (!downPos) return;
            const dx = e.clientX - downPos.x;
            const dy = e.clientY - downPos.y;
            const dt = Date.now() - downPos.time;
            const wasDrag = isDragging;
            downPos = null;
            isDragging = false;

            if (wasDrag) {
                if (this.shapeCarouselEl) {
                    const width = Math.max(1, this.shapeCarouselEl.clientWidth);
                    const targetPage = Math.round(this.shapeCarouselEl.scrollLeft / width);
                    this.goToShapePage(targetPage);
                }
                return;
            }

            if (Math.hypot(dx, dy) <= 14 && dt <= 650) {
                e.stopPropagation();
                triggerSelect();
            }
        };

        btn.addEventListener('pointerup', onPointerEnd);
        btn.addEventListener('pointercancel', onPointerEnd);

        btn.addEventListener('click', (e: MouseEvent) => {
            e.stopPropagation();
            triggerSelect();
        });

        this.shapeButtons.set(item.type, btn);
        return btn;
    }

    private createPropButton(kind: 'line' | 'fill' | 'ratio', label: string): HTMLButtonElement {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = kind === 'ratio' ? 'prop-btn is-toggle' : 'prop-btn';
        btn.style.touchAction = 'manipulation';
        btn.setAttribute('data-tb', kind);
        setAccessibleTooltip(btn, label);
        return btn;
    }

    private createLineTraySection(): HTMLElement {
        const section = document.createElement('div');
        section.className = 'tray-section tray-line';
        section.setAttribute('data-t', 'line');
        section.hidden = true;
        this.shapeLineTray = section;

        const grid = document.createElement('div');
        grid.className = 'line-grid';
        grid.setAttribute('role', 'radiogroup');
        grid.setAttribute('aria-label', 'Estilo de línea');

        const lineStyles: Array<{ pattern: StrokePattern; cls: string; label: string }> = [
            { pattern: 'solid', cls: '', label: 'Continua' },
            { pattern: 'dashed', cls: 'is-dashed', label: 'Guiones' },
            { pattern: 'dotted', cls: 'is-dotted', label: 'Puntos' },
        ];

        for (const item of lineStyles) {
            const chip = document.createElement('button');
            chip.type = 'button';
            chip.className = 'line-chip';
            chip.style.touchAction = 'manipulation';
            chip.setAttribute('role', 'radio');
            chip.setAttribute('data-pattern', item.pattern);
            setAccessibleTooltip(chip, item.label);

            const pill = document.createElement('span');
            pill.className = 'popover-line-chip-pill';
            pill.setAttribute('aria-hidden', 'true');

            const bar = document.createElement('div');
            bar.className = `popover-line-bar ${item.cls}`;
            pill.appendChild(bar);
            chip.appendChild(pill);

            bindTapOrClick(chip, () => {
                this.host.state.pattern = item.pattern;
                this.host.state.lineStyle = item.pattern;
                this.host.callbacks.onChangeLineStyle?.(item.pattern);
                this.updateShapeLineVisual();
                this.shapeOpenTray = ''; // Auto-cierre de la bandeja tras elegir
                this.syncShapeTrayVisual();
            });

            this.shapeLineOptionButtons.set(item.pattern, chip);
            grid.appendChild(chip);
        }

        section.appendChild(grid);
        return section;
    }

    private createFillTraySection(): HTMLElement {
        const section = document.createElement('div');
        section.className = 'tray-section tray-fill';
        section.setAttribute('data-t', 'fill');
        section.hidden = true;
        this.shapeFillTray = section;

        // Fila 1: selector de modo de relleno en 5 columnas
        const grid = document.createElement('div');
        grid.className = 'tray-fill-grid';
        grid.setAttribute('role', 'radiogroup');
        grid.setAttribute('aria-label', 'Modo de relleno');

        const modes: Array<{ id: ShapeFillPattern | 'off'; label: string }> = [
            { id: 'off', label: 'Off' },
            { id: 'solid', label: 'Sólido' },
            { id: 'hachure', label: 'Rayado' },
            { id: 'cross-hatch', label: 'Trama' },
            { id: 'dots', label: 'Puntos' },
        ];

        for (const mode of modes) {
            const chip = document.createElement('button');
            chip.type = 'button';
            chip.className = mode.id === 'off' ? 'fill-chip is-off' : 'fill-chip';
            chip.style.touchAction = 'manipulation';
            chip.setAttribute('role', 'radio');
            chip.setAttribute('data-fill', mode.id);
            setAccessibleTooltip(chip, mode.label);
            chip.appendChild(createFillGlyph(mode.id, 3, `tray-chip-${mode.id}`));

            bindTapOrClick(chip, () => {
                if (mode.id === 'off') {
                    this.host.state.fillEnabled = false;
                    this.host.callbacks.onToggleFillEnabled?.(false);
                } else {
                    this.host.state.fillEnabled = true;
                    this.host.state.fillPattern = mode.id;
                    this.host.callbacks.onToggleFillEnabled?.(true);
                    this.host.callbacks.onChangeFillPattern?.(mode.id);
                }
                this.updateShapeFillGlyphs();
            });

            this.shapeFillPatternButtons.set(mode.id, chip);
            grid.appendChild(chip);
        }
        section.appendChild(grid);

        // Fila 2 (solo con relleno activo): densidad, opacidad y color del relleno
        const detail = document.createElement('div');
        detail.className = 'fill-detail';
        this.shapeFillDetailEl = detail;

        const densSection = document.createElement('div');
        densSection.className = 'fill-density';
        densSection.hidden = true;
        this.shapeDensitySection = densSection;
        const densInner = document.createElement('div');
        densInner.className = 'density-inner';
        this.shapeDensitySlider = new SliderControl({
            min: 1,
            max: 5,
            step: 1,
            value: this.host.state.fillDensity ?? 3,
            variant: 'sm',
            ariaLabel: 'Densidad de trama',
            onChange: (val) => {
                this.host.state.fillDensity = val;
                this.host.callbacks.onChangeFillDensity?.(val);
                this.updateShapeFillGlyphs();
            },
        });
        densInner.appendChild(this.shapeDensitySlider.element);
        densSection.appendChild(densInner);

        const swatchRow = document.createElement('div');
        swatchRow.className = 'fill-swatch-row';
        swatchRow.setAttribute('role', 'radiogroup');
        swatchRow.setAttribute('aria-label', 'Color de relleno');
        this.shapeSubFillRowEl = swatchRow;

        detail.append(densSection, swatchRow);
        section.appendChild(detail);
        return section;
    }

    private isShapeTypeActive(type: ShapeType): boolean {
        const active = this.host.state.shapeType || 'rect';
        return type === active || getShapePlugin(type) === getShapePlugin(active);
    }

    private isActiveShapeClosed(): boolean {
        return getShapePlugin(this.host.state.shapeType || 'rect').isClosed;
    }

    private goToShapePage(index: number): void {
        const clamped = Math.max(0, Math.min(this.shapePageCount - 1, index));
        this.shapePageIndex = clamped;
        const carousel = this.shapeCarouselEl;
        if (carousel) {
            const left = clamped * carousel.clientWidth;
            if (typeof carousel.scrollTo === 'function') {
                carousel.scrollTo({ left, behavior: 'smooth' });
            } else {
                carousel.scrollLeft = left;
            }
        }
        this.updateShapePager();
    }

    private updateShapePager(): void {
        const pager = this.shapePagerEl;
        if (!pager) return;
        pager.replaceChildren();
        const total = this.shapePageCount;
        const current = this.shapePageIndex;

        const dots = document.createElement('div');
        dots.className = 'shape-pager-dots';
        for (let i = 0; i < total; i++) {
            const dot = document.createElement('button');
            dot.type = 'button';
            dot.className = i === current ? 'dot shape-pager-btn is-active' : 'dot shape-pager-btn';
            dot.style.touchAction = 'manipulation';
            dot.setAttribute('aria-current', i === current ? 'true' : 'false');
            setAccessibleTooltip(dot, `Página ${i + 1}`);
            bindTapOrClick(dot, () => this.goToShapePage(i));
            dots.appendChild(dot);
        }

        pager.append(
            this.createShapePagerArrow('prev', current === 0),
            dots,
            this.createShapePagerArrow('next', current >= total - 1),
        );
    }

    private createShapePagerArrow(direction: 'prev' | 'next', disabled: boolean): HTMLButtonElement {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `arrow shape-pager-btn shape-pager-${direction}`;
        btn.style.touchAction = 'manipulation';
        btn.disabled = disabled;
        setAccessibleTooltip(btn, direction === 'prev' ? 'Formas anteriores' : 'Más formas');
        btn.appendChild(createSvg(direction === 'prev' ? ICONS.chevronLeft : ICONS.chevronRight, { size: 12, strokeWidth: 2 }));
        bindTapOrClick(btn, () => {
            if (btn.disabled) return;
            this.goToShapePage(this.shapePageIndex + (direction === 'prev' ? -1 : 1));
        });
        return btn;
    }

    private toggleShapeTray(tray: 'line' | 'fill' | ''): void {
        const next = this.shapeOpenTray === tray ? '' : tray;
        this.shapeOpenTray = next === 'fill' && !this.isActiveShapeClosed() ? '' : next;
        this.syncShapeTrayVisual();
    }

    private syncShapeTrayVisual(): void {
        const open = this.shapeOpenTray;
        const isOpen = open !== '';
        const sync = (btn: HTMLElement | undefined, section: HTMLElement | undefined, isSectionOpen: boolean) => {
            if (btn) {
                btn.classList.toggle('is-open', isSectionOpen);
                btn.setAttribute('aria-expanded', String(isSectionOpen));
            }
            if (section) {
                section.hidden = !isSectionOpen;
                section.classList.toggle('is-open', isSectionOpen);
            }
        };
        sync(this.shapeLineBtn, this.shapeLineTray, open === 'line');
        sync(this.shapeFillBtn, this.shapeFillTray, open === 'fill');
        if (this.shapeContextTray) {
            this.shapeContextTray.hidden = !isOpen;
            this.shapeContextTray.classList.toggle('is-open', isOpen);
            this.shapeContextTray.setAttribute('data-open', open || 'none');
        }
    }

    updateShapeButtonsVisual(): void {
        for (const [type, btn] of this.shapeButtons) {
            const isActive = this.isShapeTypeActive(type);
            btn.classList.toggle('is-active', isActive);
            btn.setAttribute('aria-checked', String(isActive));
            btn.setAttribute('aria-pressed', String(isActive));
        }
    }

    updateShapeFillAvailability(): void {
        const closed = this.isActiveShapeClosed();
        if (this.shapeFillBtn) {
            this.shapeFillBtn.classList.toggle('is-disabled', !closed);
            this.shapeFillBtn.setAttribute('aria-disabled', String(!closed));
        }
        if (!closed && this.shapeOpenTray === 'fill') {
            this.shapeOpenTray = '';
            this.syncShapeTrayVisual();
        }
    }

    updateShapeRegularizeVisual(): void {
        if (!this.shapeRegularizeBtn) return;
        const on = Boolean(this.host.state.regularize);
        this.shapeRegularizeBtn.classList.toggle('is-on', on);
        this.shapeRegularizeBtn.setAttribute('aria-pressed', String(on));
    }

    updateShapeLineVisual(): void {
        const pattern = this.host.state.pattern || this.host.state.lineStyle || 'solid';
        if (this.shapeLineGlyphContainer) {
            const bar = document.createElement('div');
            const cls = pattern === 'dashed' ? 'is-dashed' : pattern === 'dotted' ? 'is-dotted' : '';
            bar.className = `popover-line-bar prop-line-preview ${cls}`;
            this.shapeLineGlyphContainer.replaceChildren(bar);
        }
        for (const [pat, btn] of this.shapeLineOptionButtons) {
            const active = pat === pattern;
            btn.classList.toggle('is-active', active);
            btn.setAttribute('aria-checked', String(active));
        }
    }

    updateShapeFillGlyphs(): void {
        const fillActive = Boolean(this.host.state.fillEnabled);
        const pat: ShapeFillPattern | 'off' = fillActive ? (this.host.state.fillPattern ?? 'solid') : 'off';
        const dens = this.host.state.fillDensity ?? 3;
        const col = this.host.state.fillColor || this.host.state.color || '#2f6bff';

        this.host.container.style.setProperty('--fc', col);

        if (this.shapeFillBtn) {
            this.shapeFillBtn.classList.toggle('has-fill', fillActive);
        }
        if (this.shapeFillGlyphContainer) {
            this.shapeFillGlyphContainer.replaceChildren(createFillGlyph(pat, dens, 'bar-fill-glyph'));
        }

        for (const [id, btn] of this.shapeFillPatternButtons) {
            const isActive = id === pat;
            btn.classList.toggle('is-active', isActive);
            btn.setAttribute('aria-checked', String(isActive));
        }

        if (this.shapeFillDetailEl) {
            this.shapeFillDetailEl.hidden = !fillActive;
        }
        const showDensity = fillActive && pat !== 'solid' && pat !== 'off';
        if (this.shapeDensitySection) {
            this.shapeDensitySection.hidden = !showDensity;
            this.shapeDensitySection.classList.toggle('is-shown', showDensity);
        }
        this.shapeDensitySlider?.setValue(dens, false);

        this.renderShapeSubFillSwatches();
    }

    syncActiveFillSwatchClasses(): void {
        const activeColor = (this.host.state.fillColor || this.host.state.color).toUpperCase();
        const activeOp = this.host.state.fillOpacity !== undefined
            ? (this.host.state.fillOpacity <= 1 ? Math.round(this.host.state.fillOpacity * 100) : Math.round(this.host.state.fillOpacity))
            : null;
        for (const sw of this.shapeSubFillButtons.values()) {
            const swColor = (sw.dataset.color || '').toUpperCase();
            const swOp = Number(sw.dataset.opacity ?? 100);
            const active = swColor === activeColor && (activeOp === null || swOp === activeOp);
            sw.classList.toggle('is-active', active);
            sw.setAttribute('aria-checked', String(active));
        }
    }

    private applyShapeFillPickerResult(newColor: string, normOpacity: number): void {
        const opPercent = Math.round(normOpacity * 100);
        this.host.state.fillColor = newColor;
        this.host.state.fillOpacity = normOpacity;
        this.host.pushRecentColorForContext('shapeFill', newColor, opPercent);
        this.host.callbacks.onChangeFillColor?.(newColor);
        this.host.callbacks.onChangeFillOpacity?.(normOpacity);
        this.host.callbacks.onUpdateColorCarousels?.(cloneColorCarousels(this.host.colorCarousels));
        this.updateShapeFillGlyphs();
        this.renderShapeSubFillSwatches();
    }

    private renderShapeSubFillSwatches(): void {
        if (!this.shapeSubFillRowEl) return;
        this.shapeSubFillRowEl.replaceChildren();
        this.shapeSubFillButtons.clear();

        const ctx = this.host.getShapeFillContext();
        if (!ctx.recentColors || ctx.recentColors.length === 0) {
            ctx.recentColors = cloneColorCarousels().shapeFill.recentColors;
        }

        const activeColor = (this.host.state.fillColor || this.host.state.color).toUpperCase();
        const activeFillOp = this.host.state.fillOpacity !== undefined
            ? (this.host.state.fillOpacity <= 1 ? Math.round(this.host.state.fillOpacity * 100) : Math.round(this.host.state.fillOpacity))
            : null;
        const fillSlots = ctx.recentColors.slice(0, 6);
        const toolbarEl = (this.host.currentAnchorEl?.closest?.('.apolo-canvas-toolbar') as HTMLElement) || this.host.currentAnchorEl?.parentElement || null;

        for (let slotIdx = 0; slotIdx < fillSlots.length; slotIdx++) {
            const slot = fillSlots[slotIdx];
            const col = slot.color;
            const slotOp = slot.opacity ?? 100;
            const isActive = activeColor === col.toUpperCase() && (activeFillOp === null || slotOp === activeFillOp);
            const sw = createSwatchCircleButton({
                className: 'fill-swatch',
                color: col,
                opacity: slotOp,
                active: isActive,
                innerClass: 'popover-swatch-inner',
                title: `Color de relleno ${col} (${slotOp}%)`,
                dataset: { color: col.toUpperCase(), opacity: String(slotOp) },
                attrs: { role: 'radio', 'aria-checked': String(isActive) },
                onClick: (e) => {
                    if (sw.classList.contains('is-active')) {
                        e?.stopPropagation();
                        this.host.colorPicker.open(
                            sw,
                            this.host.state.slot,
                            toolbarEl as HTMLElement,
                            col,
                            (newColor, opacity) => {
                                const normOpacity = this.host.toUnitOpacity(opacity, slotOp / 100);
                                slot.color = newColor;
                                slot.opacity = Math.round(normOpacity * 100);
                                this.applyShapeFillPickerResult(newColor, normOpacity);
                            },
                            null,
                            slotOp,
                            this.host.getContextRecentHexes('shapeFill')
                        );
                        return;
                    }

                    const normOpacity = slotOp / 100;
                    this.host.state.fillColor = col;
                    this.host.state.fillOpacity = normOpacity;
                    this.host.pushRecentColorForContext('shapeFill', col, slotOp);
                    for (const btn of this.shapeSubFillButtons.values()) {
                        const isThis = btn === sw;
                        btn.classList.toggle('is-active', isThis);
                        btn.setAttribute('aria-checked', String(isThis));
                    }
                    this.host.callbacks.onChangeFillColor?.(col);
                    this.host.callbacks.onChangeFillOpacity?.(normOpacity);
                    this.updateShapeFillGlyphs();
                    this.syncActiveFillSwatchClasses();
                },
            });

            this.shapeSubFillButtons.set(`${col.toUpperCase()}-${slotOp}-${slotIdx}`, sw);
            this.shapeSubFillRowEl.appendChild(sw);
        }

        const addBtn = document.createElement('button');
        addBtn.type = 'button';
        addBtn.className = 'fill-swatch fill-swatch-add';
        addBtn.style.touchAction = 'manipulation';
        addBtn.setAttribute('data-apolo-popover-trigger', 'true');
        setAccessibleTooltip(addBtn, 'Personalizar color de relleno');
        addBtn.appendChild(createSvg(ICONS.plus, { size: 14, strokeWidth: 2 }));

        bindTapOrClick(addBtn, (e) => {
            e?.stopPropagation();
            const currentFillOpacity = this.host.state.fillOpacity !== undefined
                ? (this.host.state.fillOpacity <= 1 ? Math.round(this.host.state.fillOpacity * 100) : Math.round(this.host.state.fillOpacity))
                : 50;
            this.host.colorPicker.open(
                addBtn,
                this.host.state.slot,
                toolbarEl as HTMLElement,
                this.host.state.fillColor || this.host.state.color,
                (newColor, opacity) => {
                    this.applyShapeFillPickerResult(newColor, this.host.toUnitOpacity(opacity, this.host.state.fillOpacity ?? 0.5));
                },
                null,
                currentFillOpacity,
                this.host.getContextRecentHexes('shapeFill')
            );
        });

        this.shapeSubFillRowEl.appendChild(addBtn);
    }
}
