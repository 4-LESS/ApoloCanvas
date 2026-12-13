import type { EraserMode } from '../../core/types.ts';
import type { ToolEstucheState, ToolEstucheCallbacks } from '../ToolEstuche.ts';


interface EraserPanelHost {
    readonly bodyEl: HTMLElement;
    createRadioModeList<T extends string>(
        modes: Array<{ id: T; label: string }>,
        activeId: T,
        buttonMap: Map<string, HTMLElement>,
        onSelect: (id: T) => void,
    ): HTMLElement;
    readonly state: ToolEstucheState;
    readonly callbacks: ToolEstucheCallbacks;
    createSlider(
        label: string,
        currentVal: number,
        min: number,
        max: number,
        step: number,
        onChange: (val: number) => void,
        isOpacity?: boolean
    ): { element: HTMLElement; input: HTMLInputElement; bubble: HTMLElement };
    createToggleRow(title: string, initialChecked: boolean, onToggle?: (checked: boolean) => void): HTMLElement;
}

export class EraserPanel {
    private readonly host: EraserPanelHost;

    constructor(host: EraserPanelHost) {
        this.host = host;
    }

    eraserRadiusInput?: HTMLInputElement;
    eraserRadiusBubble?: HTMLElement;
    eraserPreviewDot?: HTMLElement;
    scribbleSwitch?: HTMLElement;
    eraserModeButtons: Map<string, HTMLElement> = new Map();
    onlyHighlighterSwitch?: HTMLElement;

    renderEraserContent(): void {
        this.host.bodyEl.appendChild(this.host.createRadioModeList<EraserMode>(
            [
                { id: 'whole', label: 'Borrar trazo completo' },
                { id: 'reticle', label: 'Borrar por área (retícula)' },
            ],
            this.host.state.eraserMode,
            this.eraserModeButtons,
            (id) => {
                this.host.state.eraserMode = id;
                this.host.callbacks.onSelectEraserMode(id);
            },
        ));

        const divider = document.createElement('div');
        divider.className = 'eraser-divider';
        this.host.bodyEl.appendChild(divider);

        const radiusSlider = this.host.createSlider('Tamaño del borrador', this.host.state.eraserRadius, 8, 60, 2, (val) => {
            this.host.state.eraserRadius = val;
            this.host.callbacks.onChangeEraserRadius(val);
            if (this.eraserPreviewDot) {
                const dotSize = Math.max(12, Math.min(36, val * 0.7));
                this.eraserPreviewDot.style.width = `${dotSize}px`;
                this.eraserPreviewDot.style.height = `${dotSize}px`;
            }
        });
        this.eraserRadiusInput = radiusSlider.input;
        this.eraserRadiusBubble = radiusSlider.bubble;
        this.host.bodyEl.appendChild(radiusSlider.element);

        const onlyHighlighterRow = this.host.createToggleRow('Borrar resaltador solamente', !!this.host.state.onlyHighlighter, (checked) => {
            this.host.state.onlyHighlighter = checked;
            this.host.callbacks.onToggleOnlyHighlighter?.(checked);
        });
        this.onlyHighlighterSwitch = (onlyHighlighterRow as any).__switch as HTMLElement;
        this.host.bodyEl.appendChild(onlyHighlighterRow);

        const scribbleRow = this.host.createToggleRow('Garabato para borrar', this.host.state.scribbleToErase, (checked) => {
            this.host.state.scribbleToErase = checked;
            this.host.callbacks.onToggleScribble(checked);
        });
        this.scribbleSwitch = (scribbleRow as any).__switch as HTMLElement;
        this.host.bodyEl.appendChild(scribbleRow);
    }
}
