import { DraftStorage } from './DraftStorage';
import * as vscode from 'vscode';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { WorkflowStore } from '../workflows/WorkflowStore';
import { WorkflowRunService } from '../workflows/WorkflowRunService';
import { WorkflowTreeProvider } from '../views/WorkflowTreeProvider';
import { PipelinePorts, WorkflowEditorController } from './WorkflowEditorController';
import { readWorkflow, writeWorkflow } from './workflowTransfer';
import { EditorEvent } from './protocol';

const draftKey = 'mobileflow.editor.draft.v1';
export class WorkflowEditorPanel {
  static readonly viewType = 'mobileflow.workflowEditor';
  private panel: vscode.WebviewPanel | undefined;
  private controller: WorkflowEditorController | undefined;
  private disposed = false;
  private draftWrite: Promise<unknown> = Promise.resolve();
  private readonly drafts: DraftStorage;
  private readonly legacyDrafts: DraftStorage;
  constructor(private readonly context: vscode.ExtensionContext, private readonly store: WorkflowStore,
    private readonly runs: WorkflowRunService, private readonly tree: WorkflowTreeProvider, private readonly pipelines?: PipelinePorts) {
    this.drafts = new DraftStorage(join(context.globalStorageUri.fsPath, 'workflow-editor-draft-v2.json'));
    this.legacyDrafts = new DraftStorage(join(context.globalStorageUri.fsPath, 'workflow-editor-draft-v1.json'));
  }
  async open(id?: string, fresh = false): Promise<void> {
    await this.draftWrite.catch(() => {});
    if (this.disposed) return;
    if (!this.panel) { const recovered = await this.recovered(); if (this.disposed) return; if (!this.panel) this.attach(vscode.window.createWebviewPanel(WorkflowEditorPanel.viewType, 'MobileFlow Workflow Builder', vscode.ViewColumn.Active, this.options()), recovered); }
    this.panel!.reveal();
    if (id) await this.controller!.handle({ version: 1, requestId: 'host-open', type: 'open', id });
    else if (fresh) await this.controller!.handle({ version: 1, requestId: 'host-new', type: 'new' });
  }
  async duplicate(id?: string): Promise<void> {
    await this.open(id);
    if (id && this.controller?.state().openedId !== id) return;
    await this.controller?.handle({ version: 1, requestId: 'host-duplicate', type: 'duplicate' });
  }
  async restore(panel: vscode.WebviewPanel, state: unknown): Promise<void> {
    if (this.disposed) { panel.dispose(); return; }
    if (this.panel) { panel.dispose(); this.panel.reveal(); return; }
    const recovered = state ?? await this.recovered();
    if (this.disposed) { panel.dispose(); return; }
    const current = this.panel as vscode.WebviewPanel | undefined;
    if (current) { panel.dispose(); current.reveal(); return; }
    this.attach(panel, recovered);
  }
  private async recovered(): Promise<unknown> {
    try { return await this.drafts.get() ?? await this.legacyDrafts.get() ?? this.context.globalState.get(draftKey); }
    catch (error) { void vscode.window.showWarningMessage(`MobileFlow: draft recovery failed. Saved workflows are preserved. ${String(error)}`); return undefined; }
  }
  private options(): vscode.WebviewOptions {
    return { enableScripts: true, enableCommandUris: false, localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'out', 'webview'), vscode.Uri.joinPath(this.context.extensionUri, 'media')] };
  }
  private attach(panel: vscode.WebviewPanel, recovered?: unknown): void {
    this.panel = panel; panel.webview.options = this.options();
    const send = (event: EditorEvent) => {
      if (this.panel !== panel || this.disposed) return;
      void panel.webview.postMessage(event);
      if (event.type === 'state') {
        const state = { draft: event.state.draft, openedId: event.state.openedId, baseFingerprint: event.state.baseFingerprint };
        // Draft recovery is separate from saved workflows and never executes anything.
        this.draftWrite = this.draftWrite.catch(() => {}).then(() => this.drafts.set(state));
        this.draftWrite.catch(error => { if (this.panel === panel) void panel.webview.postMessage({ type: 'error', requestId: 'draft', message: `Draft recovery could not be saved: ${String(error)}` }); });
        panel.title = `${event.state.dirty ? '• ' : ''}${event.state.draft.name || 'Workflow'} — MobileFlow`;
      }
    };
    const controller = new WorkflowEditorController(this.store, this.runs, {
      send, changed: () => this.tree.refresh(),
      chooseApk: async () => {
        const files = await vscode.window.showOpenDialog({ canSelectMany: false, canSelectFolders: false, filters: { APK: ['apk'] }, title: 'Choose a local APK for this step' });
        if (!files?.[0]) return; if (files[0].scheme !== 'file') throw new Error('Choose a local APK.'); return files[0].fsPath;
      },
      importWorkflow: async () => {
        const files = await vscode.window.showOpenDialog({ canSelectMany: false, canSelectFolders: false, filters: { 'Workflow JSON': ['json'] }, title: 'Import workflow into the builder (does not run it)' });
        if (!files?.[0]) return; if (files[0].scheme !== 'file') throw new Error('Choose a local workflow JSON file.'); return readWorkflow(files[0].fsPath);
      },
      exportWorkflow: async definition => {
        const file = await vscode.window.showSaveDialog({ filters: { 'Workflow JSON': ['json'] }, title: 'Export workflow to a new file', defaultUri: vscode.Uri.file(join(homedir(), `${definition.id}.json`)) });
        if (!file || this.panel !== panel || this.disposed) return; if (file.scheme !== 'file') throw new Error('Choose a local destination.'); await writeWorkflow(file.fsPath, definition);
      },
      confirmUpdate: async name => (await vscode.window.showWarningMessage(`Save changes to ${name}?`, { modal: true, detail: 'This updates only this saved workflow in the current VS Code profile. It does not run it.' }, 'Save Changes')) === 'Save Changes',
      confirmDiscard: async () => (await vscode.window.showWarningMessage('Replace the current unsaved draft?', { modal: true, detail: 'Saved workflows are preserved. Save or export your edits first if you want to keep them.' }, 'Replace Draft')) === 'Replace Draft'
    }, this.pipelines);
    this.controller = controller;
    if (recovered !== undefined) { try { controller.restore(recovered); } catch (error) { void vscode.window.showWarningMessage(`MobileFlow: could not restore the editor draft. ${String(error)}`); } }
    const receive = panel.webview.onDidReceiveMessage(message => { void controller.handle(message); });
    const close = panel.onDidDispose(() => { receive.dispose(); controller.dispose(); close.dispose(); if (this.panel === panel) { this.panel = undefined; this.controller = undefined; } });
    const nonce = randomBytes(24).toString('base64');
    const script = panel.webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'out', 'webview', 'webview', 'editor.js'));
    const style = panel.webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'workflow-editor.css'));
    const csp = `default-src 'none'; script-src 'nonce-${nonce}' ${panel.webview.cspSource}; style-src ${panel.webview.cspSource}; img-src ${panel.webview.cspSource}; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none';`;
    panel.webview.html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="viewport" content="width=device-width,initial-scale=1"><title>MobileFlow Workflow Builder</title><link rel="stylesheet" href="${style}"></head><body><main id="app"><p>Loading workflow builder…</p></main><script nonce="${nonce}" type="module" src="${script}"></script></body></html>`;
  }
  dispose(): void { this.disposed = true; this.controller?.dispose(); this.panel?.dispose(); }
}
