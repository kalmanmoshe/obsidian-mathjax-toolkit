import { syntaxTree } from '@codemirror/language';
import type { EditorState, Text } from '@codemirror/state';

export interface MathRange {
    contentFrom: number;
    contentTo: number;
    openingDollarPosition?: number;
    closingDollarPosition?: number;
}

export function collectMathRanges(state: EditorState, viewport: { from: number; to: number }): MathRange[] {
    const ranges: MathRange[] = [];
    let currentRange: MathRange | undefined;
    let pendingOpeningDollarPosition: number | undefined;

    syntaxTree(state).iterate({
        ...viewport,
        enter({ name, from, to }) {
            const tokenStyles = name.split('_');
            if (!tokenStyles.includes('math') || tokenStyles.includes('hmd-codeblock')) return;

            if (tokenStyles.includes('formatting-math-begin')) {
                currentRange = undefined;
                pendingOpeningDollarPosition = isSingleDollar(state.doc, from, to) ? from : undefined;
                return;
            }

            if (tokenStyles.includes('formatting-math-end')) {
                if (currentRange?.openingDollarPosition !== undefined &&
                    currentRange.contentTo === from && isSingleDollar(state.doc, from, to)) {
                    currentRange.closingDollarPosition = from;
                }
                currentRange = undefined;
                pendingOpeningDollarPosition = undefined;
                return;
            }

            // A single expression can contain several adjacent syntax tokens.
            if (currentRange?.contentTo === from) {
                currentRange.contentTo = to;
            } else {
                const openingDollarPosition = pendingOpeningDollarPosition === from - 1
                    ? pendingOpeningDollarPosition
                    : undefined;
                currentRange = { contentFrom: from, contentTo: to, openingDollarPosition };
                ranges.push(currentRange);
            }
            pendingOpeningDollarPosition = undefined;
        },
    });

    return ranges;
}

function isSingleDollar(doc: Text, from: number, to: number): boolean {
    return to === from + 1 && doc.sliceString(from, to) === '$';
}
