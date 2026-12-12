import type { ToolbarSlot } from '../core/types.ts';
import { focusProjection, type FocusCamera } from '../engine/ViewportMath.ts';

/** Temporary paper and viewport. The controller owns the ink layer and document. */
export class FocusView {
    readonly root = document.createElement('div');
    readonly bounds = document.createElement('div');
    readonly viewport = document.createElement('div');
    private readonly paper = document.createElement('div');
    private readonly observer: ResizeObserver;
    private readonly back = document.createElement('button');
    readonly width: number;
    height: number;
    projection: ReturnType<typeof focusProjection>;

    constructor(source: HTMLElement, width: number, height: number,
        slot: ToolbarSlot, close: () => void, resize: () => void) {
        this.width = width;
        this.height = height;
        const box = source.getBoundingClientRect();
        this.root.className = 'apolo-focus-view';
        this.root.setAttribute('role', 'region');
        this.root.setAttribute('aria-label', 'Canvas enfocado');
        this.bounds.className = 'apolo-focus-bounds';
        this.viewport.className = 'apolo-focus-viewport';
        this.paper.className = 'apolo-space-block apolo-focus-paper';
        for (const key of ['apoloGrid', 'apoloGridStyle', 'apoloBgTheme', 'apoloAccent', 'apoloBorder']) {
            const value = source.dataset[key];
            if (value) this.paper.dataset[key] = value;
        }
        if (source.style.backgroundColor) this.paper.style.setProperty('background-color', source.style.backgroundColor, 'important');
        this.paper.style.setProperty('--apolo-grid-step', width / (Number(source.dataset.apoloGridDensity) || 32) + 'px');
        this.paper.style.setProperty('width', width + 'px', 'important');
        this.back.type = 'button';
        this.back.className = 'apolo-focus-back';
        this.back.textContent = '‹ Volver';
        this.back.addEventListener('click', close);
        this.viewport.appendChild(this.paper);
        this.bounds.append(this.viewport, this.back);
        this.root.appendChild(this.bounds);
        this.setSlot(slot);
        document.body.appendChild(this.root);
        this.projection = this.project({ zoom: 1, panX: 0, panY: Infinity });
        this.observer = new ResizeObserver(resize);
        this.observer.observe(this.viewport);
        this.back.focus?.({ preventScroll: true });
        if (this.viewport.animate && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
            const r = this.viewport.getBoundingClientRect();
            const inset = [box.top - r.top, r.right - box.right, r.bottom - box.bottom, box.left - r.left]
                .map(n => Math.max(0, n) + 'px').join(' ');
            this.viewport.animate([{ clipPath: 'inset(' + inset + ' round 12px)' }, { clipPath: 'inset(0 round 0px)' }],
                { duration: 240, easing: 'cubic-bezier(.22,1,.36,1)' });
        }
    }

    setSlot(slot: ToolbarSlot): void {
        this.bounds.dataset.slot = slot;
    }

    project(camera: FocusCamera) {
        const w = Math.max(1, this.viewport.clientWidth);
        const h = Math.max(1, this.viewport.clientHeight);
        const p = focusProjection(camera, w, h, this.width, this.height);
        this.projection = p;
        this.paper.style.setProperty('height', this.height + 'px', 'important');
        this.paper.style.transform = 'translate(' + -p.left + 'px,' + -p.top + 'px) scale(' + p.scale + ')';
        this.viewport.style.setProperty('--apolo-paper-bottom', Math.max(0, h - this.height * p.scale) + 'px');
        return p;
    }

    destroy(): void {
        this.observer.disconnect();
        this.root.remove();
    }
}
