import type { ToolbarSlot } from '../../core/types.ts';
import type { ToolbarOptions } from '../Toolbar.ts';
const SNAP_SLOTS: ToolbarSlot[] = ['tc', 'bc', 'ml', 'mr'];
const EDGE_THRESHOLD = 36;
const UNLOCK_DELTA = 44;

interface DragState {
    pointerId: number;
    scale: number;
    initialSlot: ToolbarSlot;
    startX: number;
    startY: number;
    origLeft: number;
    origTop: number;
}

interface LockedSnap {
    slot: ToolbarSlot;
    pointerX: number;
    pointerY: number;
}

interface ToolbarPositioningHost {
    getEditingBounds(): { left: number; top: number; right: number; bottom: number; width: number; height: number };
    isVertical(): boolean;
    readonly options: ToolbarOptions;
    triggerOrientationAnimation(): void;
    applyOrientationStyles(): void;
    evaluateOverflow(): void;
    getSlotCoordinates(slot: ToolbarSlot): { x: number; y: number; width: number; height: number };
    updatePosition(): void;
    readonly container: HTMLElement;
    getDimensions(slot?: ToolbarSlot): { width: number; height: number };
    clampPosition(x: number, y: number, width: number, height: number): { x: number; y: number };
    setSlot(slot: ToolbarSlot): void;
    readonly dotsContainer: HTMLElement;
}

export class ToolbarPositioning {
    private readonly host: ToolbarPositioningHost;

    constructor(host: ToolbarPositioningHost) {
        this.host = host;
    }

    private dragState: DragState | null = null;
    lockedSnap: LockedSnap | null = null;
    currentDragPos: { x: number; y: number } | null = null;
    unlockTransitionUntil = 0;

    private getLeadingEdgeSnapSlot(
        pointerX: number,
        pointerY: number,
        toolbarRect: { left: number; top: number; right: number; bottom: number },
    ): ToolbarSlot | null {
        const bounds = this.host.getEditingBounds();
        const cx = bounds.left + bounds.width / 2;
        const cy = bounds.top + bounds.height / 2;
        const horizSpan = Math.min(240, Math.max(140, Math.round(bounds.width * 0.34)));
        const vertSpan = Math.min(240, Math.max(140, Math.round(bounds.height * 0.34)));
        const centerX = toolbarRect.left + (toolbarRect.right - toolbarRect.left) / 2;
        const centerY = toolbarRect.top + (toolbarRect.bottom - toolbarRect.top) / 2;
        const topDist = toolbarRect.top - bounds.top;
        const bottomDist = bounds.bottom - toolbarRect.bottom;
        const leftDist = toolbarRect.left - bounds.left;
        const rightDist = bounds.right - toolbarRect.right;
        const inHorizCenter = Math.abs((this.host.isVertical() ? centerX : pointerX) - cx) <= horizSpan / 2;
        const inVertCenter = Math.abs((this.host.isVertical() ? pointerY : centerY) - cy) <= vertSpan / 2;
        const deltaX = pointerX - (this.dragState?.startX ?? pointerX);
        const deltaY = pointerY - (this.dragState?.startY ?? pointerY);

        if (inHorizCenter && topDist <= EDGE_THRESHOLD && topDist < bottomDist && deltaY < 0) return 'tc';
        if (inHorizCenter && bottomDist <= EDGE_THRESHOLD && bottomDist < topDist && deltaY > 0) return 'bc';
        if (inVertCenter && leftDist <= EDGE_THRESHOLD && leftDist < rightDist && deltaX < 0) return 'ml';
        if (inVertCenter && rightDist <= EDGE_THRESHOLD && rightDist < leftDist && deltaX > 0) return 'mr';
        return null;
    }

    private shouldKeepLockedSnap(pointerX: number, pointerY: number): boolean {
        if (!this.lockedSnap) return false;
        const bounds = this.host.getEditingBounds();
        const cx = bounds.left + bounds.width / 2;
        const cy = bounds.top + bounds.height / 2;
        const horizSpan = Math.min(240, Math.max(140, Math.round(bounds.width * 0.34)));
        const vertSpan = Math.min(240, Math.max(140, Math.round(bounds.height * 0.34)));

        switch (this.lockedSnap.slot) {
            case 'tc':
                return pointerY <= this.lockedSnap.pointerY + UNLOCK_DELTA
                    && Math.abs(pointerX - cx) <= horizSpan / 2 + 30;
            case 'bc':
                return pointerY >= this.lockedSnap.pointerY - UNLOCK_DELTA
                    && Math.abs(pointerX - cx) <= horizSpan / 2 + 30;
            case 'ml':
                return pointerX <= this.lockedSnap.pointerX + UNLOCK_DELTA
                    && Math.abs(pointerY - cy) <= vertSpan / 2 + 30;
            case 'mr':
                return pointerX >= this.lockedSnap.pointerX - UNLOCK_DELTA
                    && Math.abs(pointerY - cy) <= vertSpan / 2 + 30;
        }
        return false;
    }

    private anchorToSnapSlot(slot: ToolbarSlot): void {
        const wasVertical = this.host.isVertical();
        this.host.options.slot = slot;
        if (wasVertical !== this.host.isVertical()) this.host.triggerOrientationAnimation();
        this.host.applyOrientationStyles();
        this.host.evaluateOverflow();
        const coords = this.host.getSlotCoordinates(slot);
        this.currentDragPos = { x: coords.x, y: coords.y };
        this.host.updatePosition();
    }

    // Pointer event dragging logic
    readonly onGripPointerDown = (e: PointerEvent): void => {
        e.preventDefault();
        e.stopPropagation();

        const el = e.currentTarget as HTMLElement;
        const rect = this.host.container.getBoundingClientRect();
        const measuredScale = this.host.container.offsetWidth > 0 ? rect.width / this.host.container.offsetWidth : 1;
        const scale = Number.isFinite(measuredScale) && measuredScale > 0 ? measuredScale : 1;
        this.lockedSnap = null;

        this.dragState = {
            pointerId: e.pointerId,
            scale,
            initialSlot: this.host.options.slot,
            startX: e.clientX,
            startY: e.clientY,
            origLeft: rect.left,
            origTop: rect.top,
        };

        try {
            el.setPointerCapture(e.pointerId);
        } catch {
            // best effort
        }

        this.currentDragPos = { x: rect.left, y: rect.top };
        // Freeze an in-flight glide at the visible position before the first drag delta.
        this.host.container.style.transition = 'none';
        this.host.container.style.left = rect.left + 'px';
        this.host.container.style.top = rect.top + 'px';
        this.showSnapDots();

        window.addEventListener('pointermove', this.onGripPointerMove, { passive: false });
        window.addEventListener('pointerup', this.onGripPointerUp);
        window.addEventListener('pointercancel', this.onGripPointerUp);
    };

    readonly onGripPointerMove = (e: PointerEvent): void => {
        if (!this.dragState || e.pointerId !== this.dragState.pointerId) return;
        e.preventDefault();

        const dx = (e.clientX - this.dragState.startX) / this.dragState.scale;
        const dy = (e.clientY - this.dragState.startY) / this.dragState.scale;

        const { width: curWidth, height: curHeight } = this.host.getDimensions();
        const position = this.host.clampPosition(
            this.dragState.origLeft + dx,
            this.dragState.origTop + dy,
            curWidth,
            curHeight,
        );
        const newX = position.x;
        const newY = position.y;

        this.currentDragPos = { x: newX, y: newY };
        this.host.updatePosition();

        const candidateRect = {
            left: newX,
            top: newY,
            right: newX + curWidth,
            bottom: newY + curHeight,
        };

        if (this.lockedSnap) {
            if (this.shouldKeepLockedSnap(e.clientX, e.clientY)) {
                this.anchorToSnapSlot(this.lockedSnap.slot);
                this.highlightSnapDot(this.lockedSnap.slot);
                return;
            }

            this.lockedSnap = null;
            this.unlockTransitionUntil = Date.now() + 150;
            const unlockedPosition = this.currentDragPos ?? { x: newX, y: newY };
            this.dragState.origLeft = unlockedPosition.x;
            this.dragState.origTop = unlockedPosition.y;
            this.dragState.startX = e.clientX;
            this.dragState.startY = e.clientY;
            this.currentDragPos = unlockedPosition;
            this.host.updatePosition();
            this.highlightSnapDot(null);
            return;
        }

        const triggeredSlot = this.getLeadingEdgeSnapSlot(e.clientX, e.clientY, candidateRect);
        if (triggeredSlot) {
            this.lockedSnap = { slot: triggeredSlot, pointerX: e.clientX, pointerY: e.clientY };
            this.anchorToSnapSlot(triggeredSlot);
            this.dragState.startX = e.clientX;
            this.dragState.startY = e.clientY;
            this.dragState.origLeft = this.currentDragPos!.x;
            this.dragState.origTop = this.currentDragPos!.y;
            this.showSnapDots();
            this.highlightSnapDot(triggeredSlot);
            return;
        }

        this.highlightSnapDot(null);
    };

    readonly onGripPointerUp = (e: PointerEvent): void => {
        if (!this.dragState || e.pointerId !== this.dragState.pointerId) return;

        const initialSlot = this.dragState.initialSlot;
        const targetSlot = this.lockedSnap?.slot ?? this.host.options.slot;

        this.dragState = null;
        this.lockedSnap = null;
        this.currentDragPos = null;
        this.host.container.classList.remove('is-dragging', 'is-snap-locked');
        this.hideSnapDots();

        window.removeEventListener('pointermove', this.onGripPointerMove);
        window.removeEventListener('pointerup', this.onGripPointerUp);
        window.removeEventListener('pointercancel', this.onGripPointerUp);

        this.host.setSlot(targetSlot);
        if (initialSlot !== targetSlot) this.host.options.onSlotChange(targetSlot);
    };

    private showSnapDots(): void {
        this.host.dotsContainer.replaceChildren();
        this.host.dotsContainer.hidden = false;

        const bounds = this.host.getEditingBounds();
        const horizontalWidth = Math.min(220, Math.round(bounds.width * 0.32));
        const verticalHeight = Math.min(220, Math.round(bounds.height * 0.32));
        for (const slot of SNAP_SLOTS) {
            const dot = document.createElement('div');
            const isHorizontal = slot === 'tc' || slot === 'bc';
            dot.className = `apolo-snap-dot apolo-snap-zone ${isHorizontal ? 'is-horizontal' : 'is-vertical'}`;
            dot.dataset.slot = slot;
            dot.style.setProperty('--apolo-snap-zone-width', `${isHorizontal ? horizontalWidth : 6}px`);
            dot.style.setProperty('--apolo-snap-zone-height', `${isHorizontal ? 6 : verticalHeight}px`);

            if (slot === 'tc' || slot === 'bc') {
                dot.style.left = `${bounds.left + bounds.width / 2}px`;
                dot.style.top = `${slot === 'tc' ? bounds.top + 14 : bounds.bottom - 18}px`;
            } else {
                dot.style.left = `${slot === 'ml' ? bounds.left + 14 : bounds.right - 18}px`;
                dot.style.top = `${bounds.top + bounds.height / 2}px`;
            }
            this.host.dotsContainer.appendChild(dot);
        }
    }

    private highlightSnapDot(activeSlot: ToolbarSlot | null): void {
        this.host.dotsContainer.querySelectorAll<HTMLElement>('.apolo-snap-dot').forEach(dot => {
            dot.classList.toggle('is-nearest', dot.dataset.slot === activeSlot);
        });
    }

    private hideSnapDots(): void {
        this.host.dotsContainer.hidden = true;
        this.host.dotsContainer.replaceChildren();
    }
}
