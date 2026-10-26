import { randomUUID } from 'node:crypto';
import { WorkflowStore, workflowFingerprint } from '../workflows/WorkflowStore';
import { builtinWorkflows, createBuiltin } from '../workflows/builtins';
import { validateWorkflow } from '../workflows/validation';
import type { WorkflowDefinition } from '../workflows/types';
import type { WorkflowRunService } from '../workflows/WorkflowRunService';
import { cloneDraft, only, parseDraft, record, WorkflowDraft } from './state';
import { EditorEvent, EditorState, parseEditorRequest } from './protocol';
import { validationIssues } from './validationIssues';
import { executionUnavailable, requireExecutableWorkflow } from '../workflows/compatibility';
import { builtinReleasePipelines, pipelineFingerprint, ReleasePipeline, ReleasePipelineStore, validateReleasePipeline } from '../workflows/releasePipeline';
import type { ReleaseStep } from '../workflows/releaseTypes';
import type { StepResult, WorkflowResult } from '../workflows/types';
import type { TransferableWorkflow } from './workflowTransfer';

/** Release pipelines are stored and run by the project-build side; the editor only edits them. */
export interface PipelinePorts {
  store: ReleasePipelineStore;
  run(pipeline: ReleasePipeline, onStep: (step: { index: number; type: ReleaseStep['type']; state: string; message?: string }) => void):
    Promise<{ state: 'succeeded' | 'failed' | 'cancelled'; project: string; steps: { type: ReleaseStep['type']; state: string; message?: string }[] } | undefined>;
}
export interface EditorPorts {
  send(event: EditorEvent): void;
  chooseApk(): Promise<string | undefined>;
  importWorkflow(): Promise<TransferableWorkflow | undefined>;
  exportWorkflow(definition: TransferableWorkflow): Promise<void>;
  confirmUpdate(name: string): Promise<boolean>;
  confirmDiscard(): Promise<boolean>;
  changed(): void;
}
export class WorkflowEditorController {
  private draft: WorkflowDraft = { version: 1, id: `workflow-${randomUUID()}`, name: 'New workflow', steps: [] };
  private openedId: string | undefined;
  private baseFingerprint: string | undefined;
  private original = JSON.stringify(this.draft);
  private busy = false;
  private runRequested = false;
  private execution: EditorState['execution'];
  private disposed = false;
  private running: AbortController | undefined;
  private pending: Promise<void> = Promise.resolve();
  constructor(private readonly store: WorkflowStore, private readonly runs: Pick<WorkflowRunService, 'run'>, private readonly ports: EditorPorts,
    private readonly pipelines?: PipelinePorts) {}
  private savedPipelines(): ReleasePipeline[] { try { return this.pipelines?.store.list() ?? []; } catch { return []; } }
  private fingerprint(draft: WorkflowDraft | WorkflowDefinition | ReleasePipeline): string { return draft.version === 3 ? pipelineFingerprint(draft) : workflowFingerprint(draft); }
  state(): EditorState {
    return { draft: cloneDraft(this.draft), openedId: this.openedId, baseFingerprint: this.baseFingerprint, dirty: JSON.stringify(this.draft) !== this.original,
      busy: this.busy || this.runRequested, execution: this.execution ? structuredClone(this.execution) : undefined,
      saved: [...this.store.list().map(({ id, name, version }) => ({ id, name: version === 2 ? `iOS · ${name}` : name })), ...this.savedPipelines().map(({ id, name }) => ({ id, name: `Release · ${name}` }))],
      issues: validationIssues(this.draft), executionUnavailable: this.draft.version === 3 ? (this.pipelines ? undefined : 'Release pipelines cannot run in this window.') : executionUnavailable({ version: this.draft.version }) };
  }
  restore(input: unknown): void {
    const saved = record(input); only(saved, ['draft', 'openedId', 'baseFingerprint']);
    const draft = parseDraft(saved.draft);
    if (saved.openedId !== undefined) {
      if (typeof saved.openedId !== 'string' || saved.openedId !== draft.id || typeof saved.baseFingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(saved.baseFingerprint)) throw new Error('The recovered editor draft has invalid save metadata.');
      this.openedId = saved.openedId; this.baseFingerprint = saved.baseFingerprint;
      const current = draft.version === 3 ? this.savedPipelines().find(item => item.id === saved.openedId) : this.store.list().find(item => item.id === saved.openedId);
      this.original = current && this.fingerprint(current) === this.baseFingerprint ? JSON.stringify(cloneDraft(current)) : '';
    } else { this.openedId = undefined; this.baseFingerprint = undefined; this.original = ''; }
    this.draft = draft;
  }
  handle(input: unknown): Promise<void> {
    if (this.disposed) return Promise.resolve();
    let request: ReturnType<typeof parseEditorRequest>;
    try { request = parseEditorRequest(input); }
    catch (error) { this.ports.send({ type: 'error', requestId: 'invalid', message: message(error) }); return Promise.resolve(); }
    // Cancellation must not queue behind the operation it is cancelling.
    if (request.type === 'cancel') { this.running?.abort(); this.sendState(request.requestId); return Promise.resolve(); }
    if (request.type === 'ready') { this.sendState(request.requestId); return Promise.resolve(); }
    if (this.busy || this.runRequested) { this.ports.send({ type: 'error', requestId: request.requestId, message: 'Cancel or finish this run before editing or saving.' }); return Promise.resolve(); }
    if (request.type === 'run') this.runRequested = true;
    const operation = this.pending.then(async () => {
      if (this.disposed) return;
      try {
        switch (request.type) {
          case 'edit':
            if (this.openedId && request.draft.id !== this.openedId) throw new Error('A saved workflow id cannot change. Use Duplicate for a new id.');
            if (this.openedId && request.draft.version !== this.draft.version) throw new Error('A saved workflow platform cannot change. Create a new workflow for another platform.');
            this.draft = cloneDraft(request.draft); break;
          case 'new':
            if (!(await this.mayReplace())) break;
            if (request.platform === 'release' || builtinReleasePipelines.some(item => item.id === request.templateId)) {
              if (!this.pipelines) throw new Error('Release pipelines are unavailable in this window.');
              const template = request.templateId ? builtinReleasePipelines.find(item => item.id === request.templateId) : undefined;
              if (request.templateId && !template) throw new Error('Choose a release pipeline template.');
              this.load(template ? { ...template, steps: template.steps.map(step => ({ ...step })), id: `pipeline-${randomUUID()}` }
                : { version: 3, kind: 'release', id: `pipeline-${randomUUID()}`, name: 'New release pipeline', steps: [] }); break;
            }
            if (request.platform === 'ios' || request.templateId === 'ios-device-identity') {
              if (request.templateId && request.templateId !== 'ios-device-identity') throw new Error('Choose an iOS workflow template.');
              if (request.platform === 'android') throw new Error('The iOS template requires platform ios.');
              this.load({ version: 2, platform: 'ios', id: `workflow-${randomUUID()}`, name: request.templateId ? 'iOS Device Identity' : 'New iOS workflow', steps: request.templateId ? [{ type: 'deviceIdentity' }] : [] }); break;
            }
            if (request.templateId && !builtinWorkflows.some(item => item.id === request.templateId)) throw new Error('Choose an available workflow template.');
            this.load(request.templateId ? { ...createBuiltin(request.templateId), id: `workflow-${randomUUID()}` } : { version: 1, id: `workflow-${randomUUID()}`, name: 'New workflow', steps: [] }); break;
          case 'open': {
            if (!(await this.mayReplace())) break;
            const definition = this.store.list().find(item => item.id === request.id);
            const pipeline = this.savedPipelines().find(item => item.id === request.id);
            const builtinPipeline = builtinReleasePipelines.find(item => item.id === request.id);
            if (definition) this.load(definition, true);
            else if (pipeline) this.load(pipeline, true);
            else if (builtinPipeline) this.load({ ...builtinPipeline, steps: builtinPipeline.steps.map(step => ({ ...step })), id: `pipeline-${randomUUID()}` });
            else if (builtinWorkflows.some(item => item.id === request.id)) this.load({ ...createBuiltin(request.id), id: `workflow-${randomUUID()}` });
            else throw new Error('That workflow is unavailable. Refresh the saved list.');
            break;
          }
          case 'pickApk': {
            const step = this.draft.steps[request.index]; if (step?.type !== 'install') throw new Error('Choose an install step.');
            const file = await this.ports.chooseApk(); if (file && !this.disposed) this.draft.steps[request.index] = { type: 'install', apkPath: file }; break;
          }
          case 'save': {
            if (this.draft.version === 3) {
              if (!this.pipelines) throw new Error('Release pipelines are unavailable in this window.');
              const pipeline = validateReleasePipeline(this.draft);
              if (this.openedId) { if (!(await this.ports.confirmUpdate(pipeline.name)) || this.disposed) break; await this.pipelines.store.update(this.openedId, pipeline, this.baseFingerprint!); }
              else await this.pipelines.store.save(pipeline);
              this.load(pipeline, true); this.ports.changed(); break;
            }
            const definition = validateWorkflow(this.draft);
            if (this.openedId) { if (!(await this.ports.confirmUpdate(definition.name)) || this.disposed) break; await this.store.update(this.openedId, definition, this.baseFingerprint!); }
            else await this.store.save(definition);
            this.load(definition, true); this.ports.changed(); break;
          }
          case 'duplicate': {
            if (this.draft.version === 3) {
              if (!this.pipelines) throw new Error('Release pipelines are unavailable in this window.');
              const copy = await this.pipelines.store.duplicate(this.draft, `pipeline-${randomUUID()}`); this.load(copy, true); this.ports.changed(); break;
            }
            const copy = await this.store.duplicate(this.draft); this.load(copy, true); this.ports.changed(); break;
          }
          case 'import': {
            if (!(await this.mayReplace())) break;
            const definition = await this.ports.importWorkflow(); if (definition && !this.disposed) this.load(definition); break;
          }
          case 'export': await this.ports.exportWorkflow(this.draft.version === 3 ? validateReleasePipeline(this.draft) : validateWorkflow(this.draft)); break;
          case 'run': {
            if (this.draft.version === 3) { await this.runPipeline(); break; }
            const definition = validateWorkflow(this.draft); requireExecutableWorkflow(definition); this.busy = true; this.running = new AbortController();
            this.execution = { state: 'preparing', steps: [] }; this.ports.send({ type: 'execution', state: 'preparing' });
            try {
              const result = await this.runs.run(definition, { signal: this.running.signal,
                started: device => { this.execution = { state: 'running', serial: device.serial, steps: [] }; if (!this.disposed) this.ports.send({ type: 'execution', state: 'running', serial: device.serial }); },
                step: step => { if (this.execution) this.execution.steps[step.index] = structuredClone(step); if (!this.disposed) this.ports.send({ type: 'execution', state: 'running', step }); } });
              this.execution = { state: 'finished', serial: result?.serial, steps: result?.steps ?? [], result };
              if (!this.disposed) this.ports.send({ type: 'execution', state: 'finished', result });
            } finally { this.running = undefined; this.busy = false; if (this.execution?.state !== 'finished') { this.execution = { state: 'finished', steps: [] }; if (!this.disposed) this.ports.send({ type: 'execution', state: 'finished' }); } }
            break;
          }
        }
        this.sendState(request.requestId);
      } catch (error) {
        if (!this.disposed) { this.ports.send({ type: 'error', requestId: request.requestId, message: message(error) }); this.sendState(request.requestId); }
      } finally {
        if (request.type === 'run') { this.runRequested = false; this.sendState(request.requestId); }
      }
    });
    this.pending = operation.catch(() => {}); return operation;
  }
  /**
   * Hands the pipeline to the project-build side, which asks for the project and shows its own single
   * confirmation. Steps stream into the editor's run activity as they finish.
   */
  private async runPipeline(): Promise<void> {
    if (!this.pipelines) throw new Error('Release pipelines are unavailable in this window.');
    const pipeline = validateReleasePipeline(this.draft);
    this.busy = true; this.execution = { state: 'preparing', steps: [] }; this.ports.send({ type: 'execution', state: 'preparing' });
    const toResult = (step: { type: ReleaseStep['type']; state: string; message?: string }, index: number): StepResult =>
      ({ index, type: step.type, state: step.state as StepResult['state'], ...(step.state === 'failed' || step.state === 'cancelled' ? { error: step.message } : step.message ? { output: { message: step.message } } : {}) });
    try {
      const outcome = await this.pipelines.run(pipeline, step => {
        const result = toResult(step, step.index);
        this.execution = { state: 'running', steps: [...(this.execution?.steps ?? [])] }; this.execution.steps[step.index] = result;
        if (!this.disposed) this.ports.send({ type: 'execution', state: 'running', step: result });
      });
      const steps = outcome?.steps.map(toResult) ?? [];
      const project = outcome?.project.split(/[\\/]/).pop() ?? '';
      const result: WorkflowResult | undefined = outcome && { runId: `pipeline-${randomUUID()}`, workflowId: pipeline.id, serial: project, state: outcome.state, steps,
        ...(outcome.state !== 'succeeded' ? { error: steps.find(step => step.error)?.error } : {}) };
      this.execution = { state: 'finished', serial: project || undefined, steps, result };
      if (!this.disposed) this.ports.send({ type: 'execution', state: 'finished', result });
    } finally { this.busy = false; if (this.execution?.state !== 'finished') { this.execution = { state: 'finished', steps: [] }; if (!this.disposed) this.ports.send({ type: 'execution', state: 'finished' }); } }
  }
  private load(draft: WorkflowDraft | WorkflowDefinition | ReleasePipeline, saved = false): void {
    this.draft = cloneDraft(draft); this.openedId = saved ? draft.id : undefined;
    this.baseFingerprint = saved ? this.fingerprint(draft) : undefined; this.original = JSON.stringify(this.draft);
  }
  private async mayReplace(): Promise<boolean> { return JSON.stringify(this.draft) === this.original || this.ports.confirmDiscard(); }
  private sendState(requestId: string): void { if (!this.disposed) this.ports.send({ type: 'state', requestId, state: this.state() }); }
  dispose(): void { this.disposed = true; this.running?.abort(); }
}
function message(error: unknown): string { return error instanceof Error ? error.message : String(error); }
