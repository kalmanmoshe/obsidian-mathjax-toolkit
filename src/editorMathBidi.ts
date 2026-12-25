import { syntaxTree } from '@codemirror/language';
import { EditorSelection, StateEffect } from '@codemirror/state';
import { Decoration, Direction, EditorView, ViewPlugin, type MouseSelectionStyle, type ViewUpdate } from '@codemirror/view';
import type { WrappedMathOpening } from './settings';

const mathIsolate = Decoration.mark({
    class: 'mathjax-toolkit-bidi-source',
    bidiIsolate: Direction.LTR,
});

interface MathRange {
    from: number;
    to: number;
    opening?: number;
    closing?: number;
}

function mathRanges(view: EditorView): MathRange[] {
    const ranges: MathRange[] = [];
    let current: MathRange | undefined;
    let opening: number | undefined;

    syntaxTree(view.state).iterate({
        ...view.viewport,
        enter({ name, from, to }) {
            const styles = name.split('_');
            if (!styles.includes('math') || styles.includes('hmd-codeblock')) return;
            if (styles.includes('formatting-math-begin')) {
                current = undefined;
                opening = to - from === 1 && view.state.doc.sliceString(from, to) === '$' ? from : undefined;
                return;
            }
            if (styles.includes('formatting-math-end')) {
                if (current?.opening !== undefined && current.to === from &&
                    to - from === 1 && view.state.doc.sliceString(from, to) === '$') {
                    current.closing = from;
                }
                current = undefined;
                opening = undefined;
                return;
            }
            if (current?.to === from) {
                current.to = to;
            } else {
                current = { from, to, opening: opening === from - 1 ? opening : undefined };
                ranges.push(current);
            }
            opening = undefined;
        },
    });
    return ranges;
}

const setDetachedOpenings = StateEffect.define<ReadonlySet<number>>();

export function editorMathBidi(placement: WrappedMathOpening) {
    return ViewPlugin.fromClass(class {
        private ranges = mathRanges(this.view);
        private detached: ReadonlySet<number> = new Set();
        private destroyed = false;
        isolates = this.decorate();

        constructor(private readonly view: EditorView) {
            this.measureWraps();
        }

        update(update: ViewUpdate): void {
            if (update.docChanged || update.viewportChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) {
                this.ranges = mathRanges(update.view);
                if (update.docChanged) this.detached = new Set();
                this.isolates = this.decorate();
            }
            for (const transaction of update.transactions) {
                for (const effect of transaction.effects) {
                    if (effect.is(setDetachedOpenings)) {
                        this.detached = effect.value;
                        this.isolates = this.decorate();
                    }
                }
            }
            if (update.geometryChanged || update.viewportChanged) this.measureWraps();
        }

        docViewUpdate(): void {
            this.measureWraps();
        }

        destroy(): void {
            this.destroyed = true;
        }

        mouseSelection(event: MouseEvent): MouseSelectionStyle | null {
            if (event.button !== 0 || event.detail !== 1 || event.shiftKey ||
                event.ctrlKey || event.metaKey || event.altKey) return null;

            const anchor = this.marginAnchor(event);
            if (anchor === undefined) return null;
            let start = anchor;
            let dragging = false;
            return {
                get: (current) => {
                    // Revealing the source can change the hit position at the same pointer coordinates.
                    dragging ||= Math.hypot(current.clientX - event.clientX, current.clientY - event.clientY) >= 4;
                    if (dragging) {
                        const end = this.view.posAndSideAtCoords({ x: current.clientX, y: current.clientY }, false);
                        if (end && end.pos !== start) {
                            return EditorSelection.create([EditorSelection.range(start, end.pos, end.assoc)]);
                        }
                    }
                    return EditorSelection.create([EditorSelection.cursor(start, 1)]);
                },
                update: (update) => {
                    if (update.docChanged) start = update.changes.mapPos(start, 1);
                },
            };
        }

        private marginAnchor(event: MouseEvent): number | undefined {
            const { view } = this;
            const { clientX: x, clientY: y } = event;
            const target = event.target as Element | null;
            const row = target?.closest?.('.cm-line');
            if (!row || !view.contentDOM.contains(row)) return;

            const hit = view.posAndSideAtCoords({ x, y }, false);
            if (!hit || view.textDirectionAt(hit.pos) !== Direction.RTL) return;

            const line = view.state.doc.lineAt(hit.pos);
            if (!this.ranges.some(({ closing }) => closing !== undefined && closing >= line.from &&
                closing < line.to && !view.state.doc.sliceString(closing + 1, line.to).trim())) return;

            // The nearest CodeMirror position can belong to the LTR isolate even
            // when the pointer is in the blank margin of the surrounding RTL line.
            const contents = row.ownerDocument.createRange();
            contents.selectNodeContents(row);
            let left = Infinity;
            let verticalDistance = Infinity;
            for (const rect of Array.from(contents.getClientRects())) {
                if (rect.width <= 0 || rect.height <= 0) continue;
                const distance = Math.max(rect.top - y, y - rect.bottom, 0);
                if (distance < verticalDistance) {
                    verticalDistance = distance;
                    left = rect.left;
                } else if (distance === verticalDistance) {
                    left = Math.min(left, rect.left);
                }
            }
            return left < Infinity && x < left ? line.to : undefined;
        }

        private decorate() {
            return Decoration.set(this.ranges.map(({ from, to, opening, closing }) => {
                // Keep each visible dollar on the same side as its logical cursor boundary.
                const start = opening !== undefined && !this.detached.has(opening) ? opening : from;
                return mathIsolate.range(start, closing === undefined ? to : closing + 1);
            }));
        }

        private measureWraps(): void {
            if (placement !== 'prose') return;
            this.view.requestMeasure({
                key: this,
                read: view => {
                    const openings = new Set<number>();
                    for (const { from, to, opening, closing } of this.ranges) {
                        if (opening === undefined || view.textDirectionAt(from) !== Direction.RTL) continue;
                        const first = view.coordsForChar(opening);
                        const last = view.coordsForChar(closing ?? to - 1);
                        if (first && last && last.top > (first.top + first.bottom) / 2) openings.add(opening);
                    }
                    return { openings, ranges: this.ranges };
                },
                write: ({ openings, ranges }, view) => {
                    if (openings.size === this.detached.size && Array.from(openings).every(pos => this.detached.has(pos))) return;
                    // Dispatch after CodeMirror finishes its measure and write cycle.
                    queueMicrotask(() => {
                        if (!this.destroyed && this.ranges === ranges) view.dispatch({ effects: setDetachedOpenings.of(openings) });
                    });
                },
            });
        }
    }, {
        provide(plugin) {
            const isolates = (view: EditorView) => view.plugin(plugin)?.isolates ?? Decoration.none;
            return [
                EditorView.outerDecorations.of(isolates),
                EditorView.bidiIsolatedRanges.of(isolates),
                EditorView.mouseSelectionStyle.of((view, event) => view.plugin(plugin)?.mouseSelection(event) ?? null),
            ];
        },
    });
}
