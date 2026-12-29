import { EditorSelection } from '@codemirror/state';
import { Direction, type EditorView, type MouseSelectionStyle } from '@codemirror/view';
import type { MathRange } from './editorMathRanges';

const dragThreshold = 4;

export function mathMouseSelection(
    view: EditorView,
    mouseDown: MouseEvent,
    ranges: readonly MathRange[],
): MouseSelectionStyle | null {
    if (mouseDown.button !== 0 || mouseDown.detail !== 1 || mouseDown.shiftKey ||
        mouseDown.ctrlKey || mouseDown.metaKey || mouseDown.altKey) return null;

    const marginAnchor = rtlMarginAnchor(view, mouseDown, ranges);
    if (marginAnchor === undefined) return null;

    let selectionAnchor = marginAnchor;
    let dragging = false;
    return {
        get: pointerEvent => {
            // Revealing the source can change the hit position at the same pointer coordinates.
            const dx = pointerEvent.clientX - mouseDown.clientX;
            const dy = pointerEvent.clientY - mouseDown.clientY;
            dragging ||= Math.hypot(dx, dy) >= dragThreshold;
            if (dragging) {
                const dragHit = view.posAndSideAtCoords({ x: pointerEvent.clientX, y: pointerEvent.clientY }, false);
                if (dragHit && dragHit.pos !== selectionAnchor) {
                    return EditorSelection.create([EditorSelection.range(selectionAnchor, dragHit.pos, dragHit.assoc)]);
                }
            }
            return EditorSelection.create([EditorSelection.cursor(selectionAnchor, 1)]);
        },
        update: update => {
            if (update.docChanged) selectionAnchor = update.changes.mapPos(selectionAnchor, 1);
        },
    };
}

function rtlMarginAnchor(view: EditorView, event: MouseEvent, ranges: readonly MathRange[]): number | undefined {
    const { clientX: x, clientY: y } = event;
    const target = event.target as Element | null;
    const lineElement = target?.closest?.('.cm-line');
    if (!lineElement || !view.contentDOM.contains(lineElement)) return;

    const hit = view.posAndSideAtCoords({ x, y }, false);
    if (!hit || view.textDirectionAt(hit.pos) !== Direction.RTL) return;

    const doc = view.state.doc;
    const line = doc.lineAt(hit.pos);
    const endsWithMath = ranges.some(({ closingDollarPosition }) => {
        if (closingDollarPosition === undefined || closingDollarPosition < line.from || closingDollarPosition >= line.to) return false;
        return doc.sliceString(closingDollarPosition + 1, line.to).trim() === '';
    });
    if (!endsWithMath) return;

    // CodeMirror can hit the LTR isolate even when the pointer is in the blank RTL margin.
    const textLeftEdge = leftEdgeAtHeight(lineElement, y);
    return textLeftEdge !== undefined && x < textLeftEdge ? line.to : undefined;
}

function leftEdgeAtHeight(lineElement: Element, y: number): number | undefined {
    const lineContents = lineElement.ownerDocument.createRange();
    lineContents.selectNodeContents(lineElement);

    let leftEdge = Infinity;
    let closestVerticalDistance = Infinity;
    for (const rect of Array.from(lineContents.getClientRects())) {
        if (rect.width <= 0 || rect.height <= 0) continue;

        const verticalDistance = Math.max(rect.top - y, y - rect.bottom, 0);
        if (verticalDistance < closestVerticalDistance) {
            closestVerticalDistance = verticalDistance;
            leftEdge = rect.left;
        } else if (verticalDistance === closestVerticalDistance) {
            leftEdge = Math.min(leftEdge, rect.left);
        }
    }
    return leftEdge < Infinity ? leftEdge : undefined;
}
