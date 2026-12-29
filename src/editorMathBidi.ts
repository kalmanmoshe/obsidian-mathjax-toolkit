import { syntaxTree } from '@codemirror/language';
import { StateEffect } from '@codemirror/state';
import { Decoration, Direction, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { collectMathRanges, type MathRange } from './editorMathRanges';
import { mathMouseSelection } from './editorMathSelection';
import type { WrappedMathOpening } from './settings';

const mathIsolate = Decoration.mark({
    class: 'mathjax-toolkit-bidi-source',
    bidiIsolate: Direction.LTR,
});

const setDetachedOpenings = StateEffect.define<ReadonlySet<number>>();

export function editorMathBidi(openingPlacement: WrappedMathOpening) {
    return ViewPlugin.define(view => new EditorMathBidi(view, openingPlacement), {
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

class EditorMathBidi {
    private visibleMathRanges: MathRange[];
    private detachedOpenings: ReadonlySet<number> = new Set();
    private destroyed = false;
    isolates: DecorationSet;

    constructor(private readonly view: EditorView, private readonly openingPlacement: WrappedMathOpening) {
        this.visibleMathRanges = collectMathRanges(view.state, view.viewport);
        this.isolates = this.buildIsolates();
        this.measureWraps();
    }

    mouseSelection(event: MouseEvent) {
        return mathMouseSelection(this.view, event, this.visibleMathRanges);
    }

    update(update: ViewUpdate): void {
        const syntaxTreeChanged = syntaxTree(update.startState) !== syntaxTree(update.state);
        let isolatesNeedRebuild = update.docChanged || update.viewportChanged || syntaxTreeChanged;
        if (isolatesNeedRebuild) {
            this.visibleMathRanges = collectMathRanges(update.state, update.view.viewport);
            if (update.docChanged) this.detachedOpenings = new Set();
        }

        for (const transaction of update.transactions) {
            for (const effect of transaction.effects) {
                if (effect.is(setDetachedOpenings)) {
                    this.detachedOpenings = effect.value;
                    isolatesNeedRebuild = true;
                }
            }
        }

        if (isolatesNeedRebuild) this.isolates = this.buildIsolates();
        if (update.geometryChanged || update.viewportChanged) this.measureWraps();
    }

    docViewUpdate(): void {
        this.measureWraps();
    }

    destroy(): void {
        this.destroyed = true;
    }

    private buildIsolates(): DecorationSet {
        return Decoration.set(this.visibleMathRanges.map(range => {
            const { contentFrom, contentTo, openingDollarPosition, closingDollarPosition } = range;
            // Keep each visible dollar on the same side as its logical cursor boundary.
            const start = openingDollarPosition !== undefined && !this.detachedOpenings.has(openingDollarPosition)
                ? openingDollarPosition
                : contentFrom;
            const end = closingDollarPosition === undefined ? contentTo : closingDollarPosition + 1;
            return mathIsolate.range(start, end);
        }));
    }

    private measureWraps(): void {
        if (this.openingPlacement !== 'prose') return;

        this.view.requestMeasure({
            key: this,
            read: view => ({
                measuredRanges: this.visibleMathRanges,
                wrappedOpenings: measureWrappedOpenings(view, this.visibleMathRanges),
            }),
            write: ({ wrappedOpenings, measuredRanges }, view) => {
                const sameOpenings = wrappedOpenings.size === this.detachedOpenings.size
                    && [...wrappedOpenings].every(position => this.detachedOpenings.has(position));
                if (sameOpenings) return;

                // Dispatch after CodeMirror finishes its measure and write cycle.
                queueMicrotask(() => {
                    if (this.destroyed || this.visibleMathRanges !== measuredRanges) return;
                    view.dispatch({ effects: setDetachedOpenings.of(wrappedOpenings) });
                });
            },
        });
    }
}

function measureWrappedOpenings(view: EditorView, ranges: readonly MathRange[]): Set<number> {
    const wrappedOpenings = new Set<number>();
    for (const { contentFrom, contentTo, openingDollarPosition, closingDollarPosition } of ranges) {
        if (openingDollarPosition === undefined || view.textDirectionAt(contentFrom) !== Direction.RTL) continue;

        const openingRect = view.coordsForChar(openingDollarPosition);
        const mathEndRect = view.coordsForChar(closingDollarPosition ?? contentTo - 1);
        if (openingRect && mathEndRect && mathEndRect.top > (openingRect.top + openingRect.bottom) / 2) {
            wrappedOpenings.add(openingDollarPosition);
        }
    }
    return wrappedOpenings;
}
