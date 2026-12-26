import { patchMathJaxStyles, type MathJaxFontOutput, type MathJaxStyleEngine } from './mathjaxStyles';

export interface MathJaxRenderOptions {
    display?: boolean;
    family?: string;
    [key: string]: unknown;
}

type Render = (input: string, options?: MathJaxRenderOptions) => HTMLElement;
type RenderPromise = (input: string, options?: MathJaxRenderOptions) => Promise<HTMLElement>;

interface MathJaxNode {
    kind: string;
    childNodes: MathJaxNode[];
    attributes: {
        getExplicit(name: string): unknown;
        set(name: string, value: string): void;
    };
}

interface MathJaxParser {
    currentCS: string;
    ParseArg(name: string): MathJaxNode;
    create(type: 'node', kind: 'mrow', children: MathJaxNode[]): MathJaxNode;
    Push(node: MathJaxNode): void;
}

type InternalMath = (
    parser: MathJaxParser, text: string, level?: number | string, font?: string,
) => MathJaxNode[];

interface DirectionMacro {
    token: string;
    func(parser: MathJaxParser, name: string): void;
    args: [];
}

interface MathJaxMacroHandler {
    lookup(name: string): unknown;
    applicable(name: string): {
        lookup(name: string): unknown;
        add(name: string, macro: DirectionMacro): void;
        remove(name: string): void;
    } | null;
}

export interface MathJaxEngine extends MathJaxStyleEngine {
    _?: { input: { tex: { ParseUtil: { ParseUtil: { internalMath: InternalMath } } } } };
    startup: {
        promise: Promise<unknown>;
        document: {
            inputJax?: Array<{ parseOptions?: { handlers: { get(name: string): MathJaxMacroHandler } } }>;
            outputJax: MathJaxFontOutput & { options: { mtextInheritFont?: boolean } };
        };
    };
    tex2chtml: Render;
    tex2chtmlPromise?: RenderPromise;
    tex2mml: (input: string) => unknown;
}

// MathJax's safe-mode class filter allows the mjx- prefix.
const textBlock = 'mjx-toolkit-text-block';
const textPart = 'mjx-toolkit-text-part';
const textMath = 'mjx-toolkit-text-math';
const directionOverride = 'mjx-toolkit-text-direction';

function addClass(node: MathJaxNode, className: string): void {
    const classes = node.attributes.getExplicit('class');
    node.attributes.set('class', typeof classes === 'string' && classes ? `${classes} ${className}` : className);
}

function markTextParts(node: MathJaxNode): void {
    if (node.kind === 'TeXAtom') {
        addClass(node, textMath);
    } else if (node.kind === 'mtext' || node.kind === 'mrow' || node.kind === 'mstyle') {
        addClass(node, textPart);
        for (const child of node.childNodes) markTextParts(child);
    }
}

/** Use native browser bidi layout for text; preserve mathematical layout. */
export class MathJaxBidiPatcher {
    private active = true;
    private readonly originalRender: Render;
    private readonly originalRenderPromise?: RenderPromise;
    private readonly patchedRender: Render;
    private readonly patchedRenderPromise?: RenderPromise;
    private readonly originalInheritFont: boolean | undefined;
    private readonly restoreParser: Array<() => void> = [];
    private readonly restoreStyles?: () => void;

    constructor(
        private readonly mathJax: MathJaxEngine,
        private readonly getTextFont: () => string,
    ) {
        const outputOptions = mathJax.startup.document.outputJax.options;
        this.originalInheritFont = outputOptions.mtextInheritFont;
        this.originalRender = mathJax.tex2chtml;
        this.originalRenderPromise = mathJax.tex2chtmlPromise;

        this.patchedRender = (input, options) => this.prepareText(
            this.originalRender.call(mathJax, input, this.renderOptions(options)),
        );
        if (this.originalRenderPromise) {
            const original = this.originalRenderPromise;
            this.patchedRenderPromise = async (input, options) => this.prepareText(
                await original.call(mathJax, input, this.renderOptions(options)),
            );
        }

        outputOptions.mtextInheritFont = true;
        mathJax.tex2chtml = this.patchedRender;
        if (this.patchedRenderPromise) {
            mathJax.tex2chtmlPromise = this.patchedRenderPromise;
        }
        this.patchTextParser();
        this.restoreStyles = patchMathJaxStyles(mathJax, mathJax.startup.document.outputJax);
    }

    private patchTextParser(): void {
        const parseUtil = this.mathJax._?.input.tex.ParseUtil.ParseUtil;
        if (!parseUtil) return;

        // Keep the boundaries MathJax's parser already finds, including for expanded macros.
        const original = parseUtil.internalMath;
        const patched: InternalMath = (parser, ...args) => {
            const nodes = original.call(parseUtil, parser, ...args);
            if (this.active && parser.currentCS === '\\text') {
                for (const node of nodes) {
                    if (node.kind !== 'TeXAtom') {
                        addClass(node, textBlock);
                        markTextParts(node);
                    }
                }
            }
            return nodes;
        };
        parseUtil.internalMath = patched;
        this.restoreParser.push(() => {
            if (parseUtil.internalMath === patched) parseUtil.internalMath = original;
        });

        const macros = this.mathJax.startup.document.inputJax?.[0]?.parseOptions?.handlers.get('macro');
        const macroMap = macros?.applicable('text');
        if (!macros || !macroMap) return;

        for (const direction of ['rtl', 'ltr']) {
            if (macros.lookup(direction)) continue;
            const macro: DirectionMacro = {
                token: direction,
                args: [],
                func(parser, name) {
                    const group = parser.create('node', 'mrow', [parser.ParseArg(name)]);
                    addClass(group, directionOverride);
                    addClass(group, `${directionOverride}-${direction}`);
                    parser.Push(group);
                },
            };
            macroMap.add(direction, macro);
            this.restoreParser.push(() => {
                if (macroMap.lookup(direction) === macro) macroMap.remove(direction);
            });
        }
    }

    private renderOptions(options?: MathJaxRenderOptions): MathJaxRenderOptions | undefined {
        if (!this.active) return options;
        // Direct conversion has no surrounding DOM from which to inherit a font.
        return { ...options, family: options?.family || this.getTextFont() };
    }

    private prepareText(node: HTMLElement): HTMLElement {
        if (!this.active) return node;
        if (!node.hasAttribute('dir')) node.setAttribute('dir', 'ltr');
        node.classList.add('mathjax-toolkit-bidi-math');

        node.querySelectorAll(`.${textMath}`).forEach((formula) => {
            formula.setAttribute('dir', 'ltr');
            // Keep the formula in the paragraph's reading order even between
            // two runs of the opposite direction. CSS adds the boundary marks.
            const boundary = formula.ownerDocument.createElement('span');
            boundary.className = 'mathjax-toolkit-formula-boundary';
            formula.replaceWith(boundary);
            boundary.appendChild(formula);
        });
        node.querySelectorAll(`.${textBlock}`).forEach((block) => {
            const scope = block.parentElement?.closest(`.${directionOverride}, .${textMath}`);
            const direction = scope?.classList.contains(`${directionOverride}-rtl`) ? 'rtl'
                : scope?.classList.contains(`${directionOverride}-ltr`) ? 'ltr' : 'auto';
            block.setAttribute('dir', direction);
        });

        for (const text of Array.from(node.querySelectorAll<HTMLElement>(
            'mjx-mtext mjx-utext[variant="-explicitFont"]',
        ))) {
            if (text.parentElement?.classList.contains(textPart)) continue;
            if (!text.hasAttribute('dir')) text.setAttribute('dir', 'auto');
            text.classList.add('mathjax-toolkit-bidi-text');
        }
        return node;
    }

    destroy(): void {
        if (!this.active) return;
        this.active = false;
        this.restoreStyles?.();
        for (const restore of this.restoreParser) restore();
        // Do not overwrite a wrapper installed later by another plugin.
        if (this.mathJax.tex2chtml === this.patchedRender) {
            this.mathJax.tex2chtml = this.originalRender;
        }
        if (this.patchedRenderPromise &&
            this.mathJax.tex2chtmlPromise === this.patchedRenderPromise) {
            this.mathJax.tex2chtmlPromise = this.originalRenderPromise;
        }
        const options = this.mathJax.startup.document.outputJax.options;
        if (options.mtextInheritFont === true) {
            if (this.originalInheritFont === undefined) {
                delete options.mtextInheritFont;
            } else {
                options.mtextInheritFont = this.originalInheritFont;
            }
        }
    }
}
