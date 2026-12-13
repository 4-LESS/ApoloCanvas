import type { LassoMode } from '../../core/types.ts';
import type { ToolEstucheState, ToolEstucheCallbacks } from '../ToolEstuche.ts';


interface LassoPanelHost {
    readonly bodyEl: HTMLElement;
    createRadioModeList<T extends string>(
        modes: Array<{ id: T; label: string }>,
        activeId: T,
        buttonMap: Map<string, HTMLElement>,
        onSelect: (id: T) => void,
    ): HTMLElement;
    readonly state: ToolEstucheState;
    readonly callbacks: ToolEstucheCallbacks;
}

export class LassoPanel {
    private readonly host: LassoPanelHost;

    constructor(host: LassoPanelHost) {
        this.host = host;
    }

    lassoModeButtons: Map<string, HTMLElement> = new Map();

    renderLassoContent(): void {
        this.host.bodyEl.appendChild(this.host.createRadioModeList<LassoMode>(
            [
                { id: 'free', label: 'Lazo libre' },
                { id: 'rect', label: 'Lazo rectangular' },
            ],
            this.host.state.lassoMode,
            this.lassoModeButtons,
            (id) => {
                this.host.state.lassoMode = id;
                this.host.callbacks.onSelectLassoMode(id);
            },
        ));
    }
}
