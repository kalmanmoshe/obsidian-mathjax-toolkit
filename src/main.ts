import type { Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { Plugin, Notice, MarkdownView, loadMathJax, finishRenderMath } from 'obsidian';
import {
    MathjaxToolkitPluginSettingTab, DEFAULT_SETTINGS, isWrappedMathOpening,
    type WrappedMathOpening, type MathjaxToolkitPluginSettings,
} from './settings';
import { processPreamble } from './processPreamble';
import { MathJaxBidiPatcher, MathJaxEngine } from './mathjaxBidi';
import { editorMathBidi } from './editorMathBidi';
import { registerFixMathCommand } from './fixMath/fixMathCommand';
import { loadCommandMappings } from './fixMath/normalizeLatexCommands';

interface LivePreviewMathWidget {
    math?: unknown;
    containerEl?: HTMLElement;
    render?: (container: HTMLElement) => void;
}

export default class MathjaxToolkitPlugin extends Plugin {
    settings: MathjaxToolkitPluginSettings = { ...DEFAULT_SETTINGS };
    private readonly mathEditorExtensions: Extension[] = [];
    private openingPlacementSave: Promise<void> = Promise.resolve();
    private bidiPatcher?: MathJaxBidiPatcher;
    private disposed = false;
    private configurationVersion = 0;

    async onload(): Promise<void> {
        await this.loadSettings();
        this.addSettingTab(new MathjaxToolkitPluginSettingTab(this));
        registerFixMathCommand(this, () => this.settings.commandMappings);
        this.app.workspace.onLayoutReady(() => {
            void this.configMathJax();
        });
    }

    onunload(): void {
        this.disposed = true;
        this.configurationVersion++;
        this.bidiPatcher?.destroy();
        this.bidiPatcher = undefined;
        this.refreshMathViews();
    }

    async configMathJax(): Promise<void> {
        const version = ++this.configurationVersion;
        try {
            await loadMathJax();
            const mathJax = (window as unknown as { MathJax?: MathJaxEngine }).MathJax;
            if (!mathJax?.startup?.promise) {
                throw new Error('MathJax is not available.');
            }
            await mathJax.startup.promise;
            if (this.disposed || version !== this.configurationVersion) return;

            if (!this.bidiPatcher) {
                await finishRenderMath();
                if (this.disposed || version !== this.configurationVersion) return;

                this.bidiPatcher = new MathJaxBidiPatcher(mathJax, () => this.getTextFont());
                this.mathEditorExtensions[0] = editorMathBidi(this.settings.wrappedMathOpening);
                this.registerEditorExtension(this.mathEditorExtensions);
            }

            const path = this.settings.mathjaxPreambleFilePath.trim();
            if (path) {
                const preamble = await processPreamble(path, this);
                if (this.disposed || version !== this.configurationVersion) return;
                if (preamble?.trim()) {
                    mathJax.tex2mml(preamble);
                }
            }
            this.refreshMathViews();
            await finishRenderMath();
        } catch (error) {
            if (this.disposed || version !== this.configurationVersion) return;
            console.error('MathJax Toolkit: configuration failed.', error);
            new Notice('Could not configure the math renderer. See the console for details.');
        }
    }

    private getTextFont(): string {
        const view = this.app.workspace.getActiveViewOfType(MarkdownView);
        const element = view?.contentEl.querySelector<HTMLElement>(
            '.cm-content, .markdown-preview-view',
        ) ?? view?.contentEl ?? document.body;
        const ownerWindow = element.ownerDocument.defaultView;
        return ownerWindow?.getComputedStyle(element).fontFamily || 'serif';
    }

    private refreshMathViews(): void {
        this.app.workspace.iterateAllLeaves((leaf) => {
            if (leaf.view instanceof MarkdownView) {
                this.refreshLivePreviewMath(leaf.view.contentEl);
                leaf.view.previewMode.rerender(true);
            }
        });
    }

    private refreshLivePreviewMath(content: HTMLElement): void {
        // Editor.refresh() only remeasures. Obsidian caches math widget DOM, so
        // run the widget's renderer again with the current MathJax configuration.
        for (const element of Array.from(content.querySelectorAll<HTMLElement>('.cm-editor'))) {
            const editor = EditorView.findFromDOM(element);
            if (!editor) continue;

            for (const decorations of editor.state.facet(EditorView.decorations)) {
                // Obsidian's math widgets come from a Live Preview state field.
                if (typeof decorations === 'function') continue;

                decorations.between(0, editor.state.doc.length, (_from, _to, decoration) => {
                    const { widget } = decoration.spec as { widget?: LivePreviewMathWidget };
                    const container = widget?.containerEl;
                    if (typeof widget?.math === 'string' && container?.classList.contains('math') &&
                        typeof widget.render === 'function') {
                        widget.render(container);
                    }
                });
            }
        }
    }

    private async loadSettings(): Promise<void> {
        const data: unknown = await this.loadData();
        this.settings = Object.assign({}, DEFAULT_SETTINGS, data);
        if (!isWrappedMathOpening(this.settings.wrappedMathOpening)) {
            this.settings.wrappedMathOpening = DEFAULT_SETTINGS.wrappedMathOpening;
        }
        this.settings.commandMappings = loadCommandMappings(
            data && typeof data === 'object' && 'commandMappings' in data ? data.commandMappings : undefined,
        );
    }

    setWrappedMathOpening(placement: WrappedMathOpening): Promise<void> {
        const save = this.openingPlacementSave.then(async () => {
            if (this.disposed || placement === this.settings.wrappedMathOpening) return;
            const previous = this.settings.wrappedMathOpening;
            this.settings.wrappedMathOpening = placement;
            try {
                await this.saveSettings();
            } catch (error) {
                this.settings.wrappedMathOpening = previous;
                throw error;
            }
            if (this.disposed) return;
            this.mathEditorExtensions[0] = editorMathBidi(placement);
            this.app.workspace.updateOptions();
        });
        this.openingPlacementSave = save.catch(() => undefined);
        return save;
    }

    async saveSettings(didMathjaxFileLocationChange = false): Promise<void> {
        await this.saveData(this.settings);
        if (didMathjaxFileLocationChange) {
            this.app.workspace.onLayoutReady(() => {
                void this.configMathJax();
            });
        }
    }
}
