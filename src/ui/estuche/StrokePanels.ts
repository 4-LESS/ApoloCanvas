import type { PenProfileId, StrokePattern } from '../../core/types.ts';
import { ICONS, createSvg, setAccessibleTooltip } from '../theme.ts';
import type { ToolEstucheState, ToolEstucheCallbacks } from '../ToolEstuche.ts';


interface StrokePanelsHost {
    readonly state: ToolEstucheState;
    readonly callbacks: ToolEstucheCallbacks;
    readonly bodyEl: HTMLElement;
    createSlider(
        label: string,
        currentVal: number,
        min: number,
        max: number,
        step: number,
        onChange: (val: number) => void,
        isOpacity?: boolean
    ): { element: HTMLElement; input: HTMLInputElement; bubble: HTMLElement };
    createLineStylesGrid(onSelect?: (pattern: StrokePattern) => void): HTMLElement;
    createToggleRow(title: string, initialChecked: boolean, onToggle?: (checked: boolean) => void): HTMLElement;
    createPaletteSection(): HTMLElement;
    readonly container: HTMLElement;
    getOpacityPercent(): number;
}

export class StrokePanels {
    private readonly host: StrokePanelsHost;

    constructor(host: StrokePanelsHost) {
        this.host = host;
    }

    widthInput?: HTMLInputElement;
    widthBubble?: HTMLElement;
    smoothingInput?: HTMLInputElement;
    smoothingBubble?: HTMLElement;
    opacityInput?: HTMLInputElement;
    opacityBubble?: HTMLElement;
    toolButtons: Map<string, HTMLElement> = new Map();
    straightenSwitch?: HTMLElement;

    renderPenContent(): void {
        const toolsRow = document.createElement('div');
        toolsRow.className = 'popover-tools-selector';
        toolsRow.setAttribute('role', 'radiogroup');
        toolsRow.setAttribute('aria-label', 'Punta de pluma');

        const penProfiles: Array<{ id: PenProfileId; label: string; iconD: string }> = [
            { id: 'fountain', label: 'Estilográfica', iconD: ICONS.pen },
            { id: 'calli', label: 'Caligráfica', iconD: ICONS.feather },
            { id: 'ball', label: 'Bolígrafo', iconD: ICONS.ballpoint },
            { id: 'pencil', label: 'Lápiz de mina', iconD: ICONS.pencil },
        ];

        for (const t of penProfiles) {
            const btn = document.createElement('button');
            btn.type = 'button';
            const isActive = this.host.state.profileId === t.id;
            btn.className = `tool-btn popover-tool-opt ${isActive ? 'is-active' : ''}`;
            btn.style.cssText = 'display:flex;align-items:center;justify-content:center;width:100%;height:44px;min-height:44px;border-radius:14px;box-sizing:border-box;padding:8px';
            setAccessibleTooltip(btn, t.label);
            btn.setAttribute('aria-pressed', String(isActive));

            const wrap = document.createElement('div');
            wrap.className = 'icon-wrap';
            wrap.appendChild(createSvg(t.iconD, { size: 19, strokeWidth: 1.9 }));
            btn.appendChild(wrap);

            btn.onclick = () => {
                this.host.state.profileId = t.id;
                for (const [, b] of this.toolButtons) {
                    b.classList.remove('is-active');
                    b.setAttribute('aria-pressed', 'false');
                }
                btn.classList.add('is-active');
                btn.setAttribute('aria-pressed', 'true');
                this.host.callbacks.onSelectProfile(t.id);
            };

            this.toolButtons.set(t.id, btn);
            toolsRow.appendChild(btn);
        }
        this.host.bodyEl.appendChild(toolsRow);

        const widthSlider = this.host.createSlider('Grosor', this.host.state.width, 1, 20, 0.5, (val) => {
            this.host.state.width = val;
            this.host.callbacks.onChangeWidth(val);
        });
        this.widthInput = widthSlider.input;
        this.widthBubble = widthSlider.bubble;
        this.host.bodyEl.appendChild(widthSlider.element);

        const smoothingSlider = this.host.createSlider('Suavizado', Math.round(this.host.state.smoothing * 10), 0, 10, 1, (val) => {
            this.host.state.smoothing = val / 10;
            this.host.callbacks.onChangeSmoothing(this.host.state.smoothing);
        });
        this.smoothingInput = smoothingSlider.input;
        this.smoothingBubble = smoothingSlider.bubble;
        this.host.bodyEl.appendChild(smoothingSlider.element);

        this.host.bodyEl.appendChild(this.host.createLineStylesGrid((pattern) => {
            this.host.state.lineStyle = pattern;
            this.host.state.pattern = pattern;
            this.host.callbacks.onChangeLineStyle?.(pattern);
        }));

        const straightenRow = this.host.createToggleRow('Enderezar líneas', !!this.host.state.straightenLines, (checked) => {
            this.host.state.straightenLines = checked;
            this.host.callbacks.onToggleStraighten?.(checked);
        });
        this.straightenSwitch = (straightenRow as any).__switch as HTMLElement;
        this.host.bodyEl.appendChild(straightenRow);
        this.host.bodyEl.appendChild(this.host.createPaletteSection());
    }

    // =========================================================================
    // Highlighter Content
    // =========================================================================
    private createHighlighterStrokeSample(tipId: 'hlf' | 'hlr'): SVGSVGElement {
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('class', 'hl-stroke-sample');
        svg.classList.add('hl-stroke-sample');
        svg.setAttribute('viewBox', '0 0 36 14');
        svg.setAttribute('aria-hidden', 'true');

        if (tipId === 'hlf') {
            const poly = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
            poly.setAttribute('points', '6,2 34,2 30,12 2,12');
            poly.setAttribute('fill', 'currentColor');
            poly.setAttribute('opacity', '0.32');

            const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
            line.setAttribute('x1', '6');
            line.setAttribute('y1', '2');
            line.setAttribute('x2', '2');
            line.setAttribute('y2', '12');
            line.setAttribute('stroke', 'currentColor');
            line.setAttribute('stroke-width', '1.6');

            svg.append(poly, line);
        } else {
            const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
            line.setAttribute('x1', '6');
            line.setAttribute('y1', '7');
            line.setAttribute('x2', '30');
            line.setAttribute('y2', '7');
            line.setAttribute('stroke', 'currentColor');
            line.setAttribute('stroke-width', '9');
            line.setAttribute('stroke-linecap', 'round');
            line.setAttribute('opacity', '0.32');

            const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
            circle.setAttribute('cx', '6');
            circle.setAttribute('cy', '7');
            circle.setAttribute('r', '4.5');
            circle.setAttribute('fill', 'none');
            circle.setAttribute('stroke', 'currentColor');
            circle.setAttribute('stroke-width', '1.3');

            svg.append(line, circle);
        }

        return svg;
    }

    renderHighlighterContent(): void {
        this.host.container.style.setProperty('--hl-color', this.host.state.color);

        // 1. Selector de 2 Puntas simétrico (1fr 1fr) con muestra de trazo
        const toolsRow = document.createElement('div');
        toolsRow.className = 'hl-tip-grid';
        toolsRow.setAttribute('role', 'radiogroup');
        toolsRow.setAttribute('aria-label', 'Tipo de punta de marcador');
        const activeTip: PenProfileId =
            this.host.state.profileId === 'hlf' || this.host.state.profileId === 'hlr' ? this.host.state.profileId : 'hlf';

        const tips: Array<{ id: PenProfileId; label: string; fullLabel: string; iconD: string }> = [
            { id: 'hlf', label: 'Biselado', fullLabel: 'Marcador Biselado', iconD: ICONS.highlighterChisel },
            { id: 'hlr', label: 'Redondo', fullLabel: 'Marcador Redondo', iconD: ICONS.highlighterRound },
        ];

        for (const t of tips) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.setAttribute('role', 'radio');
            const isActive = activeTip === t.id;
            btn.className = `hl-tip-btn ${isActive ? 'is-active' : ''}`;
            btn.dataset.tip = t.id;
            btn.setAttribute('aria-checked', String(isActive));
            btn.setAttribute('aria-pressed', String(isActive));
            setAccessibleTooltip(btn, t.fullLabel);

            // Left side: icon + label
            const left = document.createElement('span');
            left.className = 'hl-tip-left';
            left.appendChild(createSvg(t.iconD, { size: 18, strokeWidth: 1.8 }));
            const lbl = document.createElement('span');
            lbl.textContent = t.label;
            left.appendChild(lbl);

            // Right side: stroke sample
            const sampleSvg = this.createHighlighterStrokeSample(t.id as 'hlf' | 'hlr');

            btn.append(left, sampleSvg);

            btn.onclick = () => {
                this.host.state.profileId = t.id;
                for (const [, b] of this.toolButtons) {
                    b.classList.remove('is-active');
                    b.setAttribute('aria-checked', 'false');
                    b.setAttribute('aria-pressed', 'false');
                }
                btn.classList.add('is-active');
                btn.setAttribute('aria-checked', 'true');
                btn.setAttribute('aria-pressed', 'true');
                this.host.callbacks.onSelectProfile(t.id);
            };

            this.toolButtons.set(t.id, btn);
            toolsRow.appendChild(btn);
        }
        this.host.bodyEl.appendChild(toolsRow);

        // 2. Slider Grosor (4 to 60 px)
        const widthSlider = this.host.createSlider(
            'Grosor',
            this.host.state.width,
            4,
            60,
            1,
            (val) => {
                this.host.state.width = val;
                this.host.callbacks.onChangeWidth(val);
            }
        );
        this.widthInput = widthSlider.input;
        this.widthBubble = widthSlider.bubble;
        this.host.bodyEl.appendChild(widthSlider.element);

        // 3. Slider Opacidad (10% to 100%)
        const opacitySlider = this.host.createSlider(
            'Opacidad',
            this.host.getOpacityPercent(),
            10,
            100,
            5,
            (val) => {
                const norm01 = val / 100;
                this.host.state.opacity = norm01;
                this.host.callbacks.onChangeOpacity?.(norm01);
            },
            true
        );
        this.opacityInput = opacitySlider.input;
        this.opacityBubble = opacitySlider.bubble;
        this.host.bodyEl.appendChild(opacitySlider.element);

        // 4. Toggle Row: "Enderezar líneas"
        const straightenRow = this.host.createToggleRow(
            'Enderezar líneas',
            !!this.host.state.straightenLines,
            (checked) => {
                this.host.state.straightenLines = checked;
                this.host.callbacks.onToggleStraighten?.(checked);
            }
        );
        this.straightenSwitch = (straightenRow as any).__switch as HTMLElement;
        this.host.bodyEl.appendChild(straightenRow);

        // 5. Paleta de Colores
        this.host.bodyEl.appendChild(this.host.createPaletteSection());
    }
}
