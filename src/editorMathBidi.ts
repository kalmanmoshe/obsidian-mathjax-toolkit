import { syntaxTree } from '@codemirror/language';
import { StateEffect } from '@codemirror/state';
import { Decoration, Direction, EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view';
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
            return [EditorView.outerDecorations.of(isolates), EditorView.bidiIsolatedRanges.of(isolates)];
        },
    });
}
