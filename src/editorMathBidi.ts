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
    //TODO: make the mode a setting so that users can choose their preferred behavior. like no modfing to the dilemitter tokens, adding color, a extra separator, etc.
    // Keep HyperMD's delimiter tokens in the paragraph direction so the
    // opening dollar stays next to the text that introduces the formula.
    syntaxTree(view.state).iterate({
        ...view.viewport,
        enter({ name, from, to }) {
            const styles = name.split('_');
            if (!styles.includes('math') || styles.includes('hmd-codeblock')) return;
            if (styles.includes('formatting-math-begin') || styles.includes('formatting-math-end')) return;
            if (from !== mathTo) {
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
