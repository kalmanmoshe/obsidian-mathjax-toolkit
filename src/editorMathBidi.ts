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

const setWrappedOpenings = StateEffect.define<ReadonlySet<number>>();

export function editorMathBidi(placement: WrappedMathOpening) {
    return ViewPlugin.fromClass(class {
        private ranges = mathRanges(this.view);
        private joined: ReadonlySet<number> = new Set();
        private destroyed = false;
        isolates = this.decorate();

        constructor(private readonly view: EditorView) {
            this.measureWraps();
        }

        update(update: ViewUpdate): void {
            if (update.docChanged || update.viewportChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) {
                this.ranges = mathRanges(update.view);
                if (update.docChanged) this.joined = new Set();
                this.isolates = this.decorate();
            }
            for (const transaction of update.transactions) {
                for (const effect of transaction.effects) {
                    if (effect.is(setWrappedOpenings)) {
                        this.joined = effect.value;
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
            return Decoration.set(this.ranges.map(({ from, to, opening }) => {
                // Joining the opening dollar to the isolate also updates CodeMirror's cursor order.
                return mathIsolate.range(opening !== undefined && this.joined.has(opening) ? opening : from, to);
            }));
        }

        private measureWraps(): void {
            if (placement !== 'formula') return;
            this.view.requestMeasure({
                key: this,
                read: view => {
                    const openings = new Set<number>();
                    for (const { from, to, opening } of this.ranges) {
                        if (opening === undefined) continue;
                        const { node } = view.domAtPos(from, 1);
                        const element = node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement;
                        if (!element?.closest('.mathjax-toolkit-bidi-source') || view.textDirectionAt(from) !== Direction.RTL) continue;
                        const first = view.coordsAtPos(from, -1);
                        const last = view.coordsAtPos(to, -1);
                        if (first && last && last.top > (first.top + first.bottom) / 2) openings.add(opening);
                    }
                    return { openings, ranges: this.ranges };
                },
                write: ({ openings, ranges }, view) => {
                    if (openings.size === this.joined.size && Array.from(openings).every(pos => this.joined.has(pos))) return;
                    // Dispatch after CodeMirror finishes its measure and write cycle.
                    queueMicrotask(() => {
                        if (!this.destroyed && this.ranges === ranges) view.dispatch({ effects: setWrappedOpenings.of(openings) });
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
