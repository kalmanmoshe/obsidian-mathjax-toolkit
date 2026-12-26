type FontStyles = Record<string, Record<string, string | number>>;

interface AdaptiveUsage<T> {
    used: ReadonlySet<string>;
    needsUpdate: T[];
}

export interface MathJaxStyleEngine {
    chtmlStylesheet?: () => HTMLStyleElement;
}

export interface MathJaxFontOutput {
    font?: {
        charUsage: AdaptiveUsage<[variant: string, codePoint: number]>;
        delimUsage: AdaptiveUsage<number>;
        updateStyles(styles: FontStyles): FontStyles;
    };
    insertStyles?: (styles: FontStyles) => void;
}

export function patchMathJaxStyles(engine: MathJaxStyleEngine, output: MathJaxFontOutput): (() => void) | undefined {
    const original = engine.chtmlStylesheet;
    const font = output.font;
    const insertStyles = output.insertStyles;
    if (!original || !font?.charUsage || !font.delimUsage || !insertStyles) return;

    let active = true;
    let latest: HTMLStyleElement | undefined;
    let repaired: CSSStyleSheet | undefined;
    const repair = (element: HTMLStyleElement) => {
        const sheet = element.sheet;
        if (!active || element !== latest || !sheet || sheet === repaired) return;

        // A stylesheet can lose its CSSOM rules while MathJax still tracks the glyphs as emitted.
        const { charUsage, delimUsage } = font;
        const pendingChars = charUsage.needsUpdate;
        const pendingDelims = delimUsage.needsUpdate;
        const styles: FontStyles = {};
        try {
            charUsage.needsUpdate = Array.from(charUsage.used, key => JSON.parse(key) as [string, number]);
            delimUsage.needsUpdate = Array.from(delimUsage.used, key => JSON.parse(key) as number);
            font.updateStyles(styles);
        } finally {
            charUsage.needsUpdate = pendingChars;
            delimUsage.needsUpdate = pendingDelims;
        }

        const existing = new Set(Array.from(sheet.cssRules, rule => (rule as CSSStyleRule).selectorText));
        const missing = Object.entries(styles).filter(([selector]) => !existing.has(selector));
        if (missing.length) {
            insertStyles.call(output, Object.fromEntries(missing));
            // Obsidian watches this attribute when mirroring CSSOM rules into pop-out windows.
            element.dataset.change = element.dataset.change === '1' ? '2' : '1';
        }
        repaired = sheet;
    };

    const patched = () => {
        const element = original.call(engine);
        latest = element;
        if (element.sheet) repair(element);
        else queueMicrotask(() => repair(element));
        return element;
    };
    engine.chtmlStylesheet = patched;
    return () => {
        active = false;
        if (engine.chtmlStylesheet === patched) engine.chtmlStylesheet = original;
    };
}
