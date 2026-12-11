import type { CanvasElement, Point, StrokeElement, StrokeStyle } from '../core/types.ts';
import { renderContinuousSolidStroke } from '../engine/PatternedStrokeRenderer.ts';
import { clampZoom, easeOutCubic } from '../engine/ViewportMath.ts';

export interface BoxFullscreenOptions {
    boxId: string;
    elements: () => CanvasElement[];
    boxAspect: number; // height / width
    bgColor?: string;
    gridVisible?: boolean;
    gridStyle?: string;
    gridDensity?: number;
    style: () => StrokeStyle;
    onAddStroke: (boxId: string, normPoints: Point[], style: StrokeStyle) => void;
    onClose: () => void;
}

/**
 * Full-screen canvas overlay for a single space box with its own smooth camera (0.5x - 6x),
 * pinch-to-zoom, wheel zoom, and direct S-Pen / mouse drawing.
 */
export class BoxFullscreenOverlay {
    private root: HTMLElement;
    private canvas: HTMLCanvasElement;
    private ctx: CanvasRenderingContext2D;
    private zoomLabel: HTMLElement;
    private opts: BoxFullscreenOptions;

    private zoom = 1.0;
    private panX = 0;
    private panY = 0;
    private animRaf = 0;
    private drawing = false;
    private activePoints: Point[] = [];
    private touches = new Map<number, { x: number; y: number }>();
    private pinchStartDist = 0;
    private pinchStartZoom = 1;
    private pinchWorld = { x: 0, y: 0 };

    constructor(opts: BoxFullscreenOptions) {
        this.opts = opts;
        this.root = document.createElement('div');
        this.root.className = 'apolo-fullscreen-overlay';

        this.canvas = document.createElement('canvas');
        this.canvas.className = 'apolo-fullscreen-canvas';
        this.ctx = this.canvas.getContext('2d')!;
        this.root.appendChild(this.canvas);

        // Floating control pill
        const pill = document.createElement('div');
        pill.className = 'apolo-fullscreen-pill';

        const mkBtn = (label: string, title: string, onClick: () => void, isText = false): HTMLButtonElement => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = isText ? 'apolo-zoom-btn apolo-fs-text-btn' : 'apolo-zoom-btn';
            b.textContent = label;
            b.title = title;
            b.addEventListener('click', onClick);
            return b;
        };

        this.zoomLabel = document.createElement('span');
        this.zoomLabel.className = 'apolo-zoom-label';
        this.zoomLabel.textContent = '100 %';

        pill.append(
            mkBtn('−', 'Alejar', () => this.animateZoom(this.zoom / 1.25)),
            this.zoomLabel,
            mkBtn('+', 'Acercar', () => this.animateZoom(this.zoom * 1.25)),
            mkBtn('Ajustar', 'Ajustar a pantalla', () => this.fitToScreen(), true),
            mkBtn('Cerrar', 'Cerrar pantalla completa (Esc)', () => this.destroy(), true),
        );
        this.root.appendChild(pill);
        document.body.appendChild(this.root);

        this.resize();
        this.fitToScreen(false);
        this.bindEvents();
    }

    private bindEvents(): void {
        window.addEventListener('resize', this.onResize);
        window.addEventListener('keydown', this.onKeyDown);
        this.canvas.addEventListener('pointerdown', this.onPointerDown, { passive: false });
        this.canvas.addEventListener('pointermove', this.onPointerMove, { passive: false });
        this.canvas.addEventListener('pointerup', this.onPointerUp, { passive: false });
        this.canvas.addEventListener('pointercancel', this.onPointerUp, { passive: false });
        this.canvas.addEventListener('wheel', this.onWheel, { passive: false });
    }

    private readonly onResize = (): void => {
        this.resize();
        this.paint();
    };

    private readonly onKeyDown = (e: KeyboardEvent): void => {
        if (e.key === 'Escape') {
            e.preventDefault();
            this.destroy();
        }
    };

    private resize(): void {
        const ratio = Math.max(1, window.devicePixelRatio || 1);
        const w = Math.max(1, window.innerWidth);
        const h = Math.max(1, window.innerHeight);
        this.canvas.width = Math.round(w * ratio);
        this.canvas.height = Math.round(h * ratio);
        this.canvas.style.width = `${w}px`;
        this.canvas.style.height = `${h}px`;
    }

    private fitToScreen(animate = true): void {
        const w = window.innerWidth;
        const h = window.innerHeight;
        const boxW = 800;
        const boxH = boxW * this.opts.boxAspect;
        const targetZoom = Math.max(0.5, Math.min(6, Math.min((w * 0.9) / boxW, (h * 0.85) / boxH)));
        const targetPanX = (w - boxW * targetZoom) / 2;
        const targetPanY = (h - boxH * targetZoom) / 2;
        if (!animate) {
            this.zoom = targetZoom;
            this.panX = targetPanX;
            this.panY = targetPanY;
            this.updateLabel();
            this.paint();
            return;
        }
        this.animateTo(targetZoom, targetPanX, targetPanY);
    }

    private animateZoom(target: number): void {
        const clamped = Math.max(0.5, Math.min(6, target));
        const cx = window.innerWidth / 2;
        const cy = window.innerHeight / 2;
        const wx = (cx - this.panX) / this.zoom;
        const wy = (cy - this.panY) / this.zoom;
        this.animateTo(clamped, cx - wx * clamped, cy - wy * clamped);
    }

    private animateTo(tz: number, tx: number, ty: number, ms = 200): void {
        if (this.animRaf) cancelAnimationFrame(this.animRaf);
        const z0 = this.zoom, x0 = this.panX, y0 = this.panY;
        const t0 = performance.now();
        const step = (now: number): void => {
            const t = Math.min(1, (now - t0) / ms);
            const e = easeOutCubic(t);
            this.zoom = z0 + (tz - z0) * e;
            this.panX = x0 + (tx - x0) * e;
            this.panY = y0 + (ty - y0) * e;
            this.updateLabel();
            this.paint();
            if (t < 1) this.animRaf = requestAnimationFrame(step);
            else this.animRaf = 0;
        };
        this.animRaf = requestAnimationFrame(step);
    }

    private updateLabel(): void {
        this.zoomLabel.textContent = `${Math.round(this.zoom * 100)} %`;
    }

    private readonly onWheel = (e: WheelEvent): void => {
        e.preventDefault();
        if (e.ctrlKey || e.metaKey) {
            const factor = Math.exp(-e.deltaY * 0.01);
            const nz = Math.max(0.5, Math.min(6, this.zoom * factor));
            const wx = (e.clientX - this.panX) / this.zoom;
            const wy = (e.clientY - this.panY) / this.zoom;
            this.zoom = nz;
            this.panX = e.clientX - wx * nz;
            this.panY = e.clientY - wy * nz;
            this.updateLabel();
        } else {
            this.panX -= e.deltaX;
            this.panY -= e.deltaY;
        }
        this.paint();
    };

    private readonly onPointerDown = (e: PointerEvent): void => {
        if (e.pointerType === 'touch') {
            this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
            if (this.touches.size === 2) {
                this.drawing = false;
                this.activePoints = [];
                const pts = Array.from(this.touches.values());
                this.pinchStartDist = Math.max(1, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y));
                this.pinchStartZoom = this.zoom;
                const cx = (pts[0].x + pts[1].x) / 2;
                const cy = (pts[0].y + pts[1].y) / 2;
                this.pinchWorld = { x: (cx - this.panX) / this.zoom, y: (cy - this.panY) / this.zoom };
            }
            e.preventDefault();
            return;
        }
        // Pen or mouse draws
        this.drawing = true;
        this.activePoints = [{
            x: (e.clientX - this.panX) / this.zoom,
            y: (e.clientY - this.panY) / this.zoom,
            pressure: e.pressure || 0.5,
            time: e.timeStamp,
        }];
        try { this.canvas.setPointerCapture(e.pointerId); } catch {}
        e.preventDefault();
    };

    private readonly onPointerMove = (e: PointerEvent): void => {
        if (e.pointerType === 'touch' && this.touches.has(e.pointerId)) {
            const prev = this.touches.get(e.pointerId)!;
            this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
            if (this.touches.size === 1) {
                this.panX += e.clientX - prev.x;
                this.panY += e.clientY - prev.y;
                this.paint();
            } else if (this.touches.size >= 2) {
                const pts = Array.from(this.touches.values());
                const dist = Math.max(1, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y));
                const cx = (pts[0].x + pts[1].x) / 2;
                const cy = (pts[0].y + pts[1].y) / 2;
                this.zoom = clampZoom((this.pinchStartZoom * dist) / this.pinchStartDist);
                this.panX = cx - this.pinchWorld.x * this.zoom;
                this.panY = cy - this.pinchWorld.y * this.zoom;
                this.updateLabel();
                this.paint();
            }
            e.preventDefault();
            return;
        }
        if (!this.drawing) return;
        this.activePoints.push({
            x: (e.clientX - this.panX) / this.zoom,
            y: (e.clientY - this.panY) / this.zoom,
            pressure: e.pressure || 0.5,
            time: e.timeStamp,
        });
        this.paint();
        e.preventDefault();
    };

    private readonly onPointerUp = (e: PointerEvent): void => {
        if (e.pointerType === 'touch') {
            this.touches.delete(e.pointerId);
            return;
        }
        if (!this.drawing) return;
        this.drawing = false;
        try { if (this.canvas.hasPointerCapture(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId); } catch {}
        if (this.activePoints.length >= 2) {
            const boxW = 800;
            const norm: Point[] = this.activePoints.map(p => ({
                x: p.x / boxW,
                y: p.y / boxW,
                pressure: p.pressure,
                time: p.time,
            }));
            this.opts.onAddStroke(this.opts.boxId, norm, this.opts.style());
        }
        this.activePoints = [];
        this.paint();
    };

    private paint(): void {
        const ratio = Math.max(1, window.devicePixelRatio || 1);
        const ctx = this.ctx;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);

        ctx.setTransform(ratio * this.zoom, 0, 0, ratio * this.zoom, ratio * this.panX, ratio * this.panY);
        const boxW = 800;
        const boxH = boxW * this.opts.boxAspect;

        // Box background & frame
        ctx.save();
        if (this.opts.bgColor && this.opts.bgColor !== 'transparent') {
            ctx.fillStyle = this.opts.bgColor;
            ctx.fillRect(0, 0, boxW, boxH);
        }
        ctx.strokeStyle = 'rgba(128, 128, 160, 0.35)';
        ctx.lineWidth = 1.5 / this.zoom;
        ctx.strokeRect(0, 0, boxW, boxH);
        ctx.clip();

        // Active grid inside the box
        if (this.opts.gridVisible !== false && this.opts.gridStyle && this.opts.gridStyle !== 'none') {
            const density = this.opts.gridDensity || 32;
            const step = boxW / density;
            ctx.save();
            if (this.opts.gridStyle === 'dots') {
                ctx.fillStyle = 'rgba(148, 163, 184, 0.28)';
                const r = Math.max(0.8, 1.2 / this.zoom);
                for (let x = step; x < boxW; x += step) {
                    for (let y = step; y < boxH; y += step) {
                        ctx.fillRect(x - r, y - r, r * 2, r * 2);
                    }
                }
            } else {
                ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
                ctx.lineWidth = 1 / this.zoom;
                ctx.beginPath();
                for (let y = step; y < boxH; y += step) {
                    ctx.moveTo(0, y);
                    ctx.lineTo(boxW, y);
                }
                if (this.opts.gridStyle === 'grid') {
                    for (let x = step; x < boxW; x += step) {
                        ctx.moveTo(x, 0);
                        ctx.lineTo(x, boxH);
                    }
                }
                ctx.stroke();
            }
            ctx.restore();
        }

        // Existing strokes
        for (const el of this.opts.elements()) {
            if (el.type !== 'stroke') continue;
            const s = el as StrokeElement;
            const pts: Point[] = [];
            for (let i = 0; i < s.points.length; i += 4) {
                pts.push({
                    x: s.points[i] * boxW,
                    y: s.points[i + 1] * boxW,
                    pressure: s.points[i + 2],
                    time: s.points[i + 3],
                });
            }
            renderContinuousSolidStroke(ctx, pts, s.style);
        }

        if (this.activePoints.length >= 2) {
            renderContinuousSolidStroke(ctx, this.activePoints, this.opts.style());
        }
        ctx.restore();
    }

    destroy(): void {
        if (this.animRaf) cancelAnimationFrame(this.animRaf);
        window.removeEventListener('resize', this.onResize);
        window.removeEventListener('keydown', this.onKeyDown);
        this.canvas.removeEventListener('pointerdown', this.onPointerDown);
        this.canvas.removeEventListener('pointermove', this.onPointerMove);
        this.canvas.removeEventListener('pointerup', this.onPointerUp);
        this.canvas.removeEventListener('pointercancel', this.onPointerUp);
        this.canvas.removeEventListener('wheel', this.onWheel);
        this.root.remove();
        this.opts.onClose();
    }
}
