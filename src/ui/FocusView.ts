import { createDotsIcon } from './theme.ts';
import { createSvgIcon } from './kit/Icon.ts';
import type { ToolbarSlot } from '../core/types.ts';
import { focusProjection, type FocusCamera } from '../engine/ViewportMath.ts';

/** Ink coordinates are normalized by paper width on both axes. */
export interface FocusBookmark {
    zoom: number;
    centerU: number;
    centerV: number;
    atTop: boolean;
}

const INITIAL_ZOOM = 0.9;

/** Temporary paper and viewport. The controller owns the ink layer and document. */
export class FocusView {
    readonly root = document.createElement('div');
    readonly bounds = document.createElement('div');
    readonly viewport = document.createElement('div');
    readonly paper = document.createElement('div');
    readonly settings = document.createElement('button');
    private readonly observer: ResizeObserver;
    private readonly back = document.createElement('button');
    readonly width: number;
    height: number;
    private viewportWidth = 0;
    private viewportHeight = 0;
    private resizeFrame = 0;
    private exitAnimation?: Animation;
    projection: ReturnType<typeof focusProjection>;

    constructor(source: HTMLElement, width: number, height: number,
        slot: ToolbarSlot, close: () => void, resize: () => void, bookmark?: FocusBookmark) {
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
        this.back.className = 'apolo-box-options-btn apolo-focus-back';
        this.back.title = 'Salir de Focus (Esc)';
        this.back.setAttribute('aria-label', 'Salir de Focus');
        this.back.appendChild(createSvgIcon('focusOut', { size: 18 }));
        this.back.addEventListener('click', close);
        this.settings.type = 'button';
        this.settings.className = 'apolo-box-options-btn';
        this.settings.title = 'Opciones del espacio';
        this.settings.setAttribute('aria-label', this.settings.title);
        this.settings.appendChild(createDotsIcon());
        this.settings.dataset.apoloPopoverTrigger = 'true';
        // Siblings of the paper stay reachable at every zoom and scroll position.
        this.viewport.append(this.paper, this.back, this.settings);
        this.bounds.appendChild(this.viewport);
        this.root.appendChild(this.bounds);
        this.setSlot(slot);
        document.body.appendChild(this.root);
        this.reserveSpace(height);
        this.projection = this.project(bookmark ? this.restoreCamera(bookmark) : { zoom: INITIAL_ZOOM, panX: 0, panY: Infinity });
        this.observer = new ResizeObserver(() => {
            if (this.resizeFrame) return;
            this.resizeFrame = requestAnimationFrame(() => {
                this.resizeFrame = 0;
                if (this.viewport.clientWidth === this.viewportWidth && this.viewport.clientHeight === this.viewportHeight) return;
                resize();
            });
        });
        this.observer.observe(this.viewport);
        this.back.focus?.({ preventScroll: true });
        if (this.canAnimate) {
            this.root.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220, easing: 'ease-out' });
            this.viewport.animate(this.transitionFrames(box),
                { duration: 380, easing: 'cubic-bezier(.2,.75,.25,1)' });
            this.viewport.addEventListener('pointerdown', () => {
                for (const animation of this.viewport.getAnimations()) animation.finish();
            }, { once: true, capture: true });
        }
    }

    get canAnimate(): boolean {
        return typeof this.viewport.animate === 'function' && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    }

    private transitionFrames(box: DOMRect): Keyframe[] {
        const r = this.viewport.getBoundingClientRect();
        const inset = [box.top - r.top, r.right - box.right, r.bottom - box.bottom, box.left - r.left]
            .map(n => Math.max(0, n) + 'px').join(' ');
        return [{ clipPath: 'inset(' + inset + ' round 12px)' }, { clipPath: 'inset(0 round 8px)' }];
    }

    leave(box: DOMRect | undefined, close: () => void): void {
        if (this.exitAnimation) return;
        if (!this.canAnimate) { close(); return; }
        this.observer.disconnect();
        if (this.resizeFrame) cancelAnimationFrame(this.resizeFrame);
        this.resizeFrame = 0;
        this.bounds.inert = true;
        if (box) this.viewport.animate(this.transitionFrames(box).reverse(),
            { duration: 250, easing: 'cubic-bezier(.4,0,.2,1)', fill: 'forwards' });
        this.exitAnimation = this.root.animate([{ opacity: 1 }, { opacity: 0 }],
            { duration: 250, easing: 'ease-in', fill: 'forwards' });
        this.exitAnimation.onfinish = close;
    }

    setSlot(slot: ToolbarSlot): void {
        this.bounds.dataset.slot = slot;
    }

    /** Extra paper belongs to this view only. Never write its height to the note. */
    reserveSpace(bottom: number): void {
        const page = this.viewport.clientHeight * this.width / Math.max(1, this.viewport.clientWidth * INITIAL_ZOOM);
        const lead = Math.max(100, page * 0.25);
        if (bottom + lead > this.height || this.height < page) {
            this.height = Math.max(this.height, Math.min(3000, Math.ceil(Math.max(page + lead, bottom + lead * 2))));
        }
    }

    bookmark(): FocusBookmark {
        const { left, top, scale, camera } = this.projection;
        const renderedWidth = this.width * scale;
        return {
            zoom: camera.zoom,
            centerU: (left + this.viewportWidth / 2) / renderedWidth,
            centerV: (top + this.viewportHeight / 2) / renderedWidth,
            atTop: top < 0.5,
        };
    }

    restoreCamera(bookmark: FocusBookmark): FocusCamera {
        const renderedWidth = this.viewport.clientWidth * bookmark.zoom;
        return {
            zoom: bookmark.zoom,
            panX: (0.5 - bookmark.centerU) * renderedWidth,
            panY: bookmark.atTop ? Infinity : (this.height / (2 * this.width) - bookmark.centerV) * renderedWidth,
        };
    }

    project(camera: FocusCamera) {
        const w = Math.max(1, this.viewport.clientWidth);
        const h = Math.max(1, this.viewport.clientHeight);
        this.viewportWidth = w;
        this.viewportHeight = h;
        const p = focusProjection(camera, w, h, this.width, this.height);
        this.projection = p;
        this.paper.style.setProperty('height', this.height + 'px', 'important');
        this.paper.style.transform = 'translate(' + -p.left + 'px,' + -p.top + 'px) scale(' + p.scale + ')';
        this.viewport.style.setProperty('--apolo-paper-bottom', Math.max(0, h - this.height * p.scale) + 'px');
        this.viewport.style.setProperty('--apolo-paper-side', Math.max(0, -p.left) + 'px');
        return p;
    }

    destroy(): void {
        if (this.exitAnimation) {
            this.exitAnimation.onfinish = null;
            this.exitAnimation.cancel();
        }
        this.observer.disconnect();
        if (this.resizeFrame) cancelAnimationFrame(this.resizeFrame);
        this.root.remove();
    }
}
