import { syntaxTree } from '@codemirror/language';
import { Decoration, Direction, EditorView, ViewPlugin, type DecorationSet } from '@codemirror/view';

const mathIsolate = Decoration.mark({
    class: 'mathjax-toolkit-bidi-source',
    bidiIsolate: Direction.LTR,
});

function mathIsolates(view: EditorView): DecorationSet {
    const ranges = [];
    let mathFrom = 0;
    let mathTo = 0;

    // Obsidian uses separate HyperMD syntax tokens for each delimiter and the TeX.
    // Join them so both dollars share the same LTR run as the formula.
    syntaxTree(view.state).iterate({
        ...view.viewport,
        enter({ name, from, to }) {
            const styles = name.split('_');
            if (!styles.includes('math') || styles.includes('hmd-codeblock')) return;
            if (from !== mathTo || styles.includes('formatting-math-begin')) {
                if (mathFrom < mathTo) ranges.push(mathIsolate.range(mathFrom, mathTo));
                mathFrom = from;
            }
            mathTo = to;
        },
    });
    if (mathFrom < mathTo) ranges.push(mathIsolate.range(mathFrom, mathTo));
    return Decoration.set(ranges);
}

export const editorMathBidi = ViewPlugin.define(view => ({
    isolates: mathIsolates(view),
    update(update) {
        if (update.docChanged || update.viewportChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) {
            this.isolates = mathIsolates(update.view);
        }
    },
}), {
    provide(plugin) {
        const isolates = (view: EditorView) => view.plugin(plugin)?.isolates ?? Decoration.none;
        return [EditorView.outerDecorations.of(isolates), EditorView.bidiIsolatedRanges.of(isolates)];
    },
});
