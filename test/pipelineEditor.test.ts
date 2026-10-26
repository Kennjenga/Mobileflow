import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addStep, cloneDraft, defaultStep, parseDraft, WorkflowDraft } from '../src/editor/state';
import { parseEditorRequest, EditorEvent, EditorState } from '../src/editor/protocol';
import { validationIssues } from '../src/editor/validationIssues';
import { decodeWorkflow, encodeWorkflow } from '../src/editor/workflowTransfer';
import { WorkflowStore } from '../src/workflows/WorkflowStore';
import { builtinReleasePipelines, ReleasePipeline, ReleasePipelineStore } from '../src/workflows/releasePipeline';
import { EditorPorts, PipelinePorts, WorkflowEditorController } from '../src/editor/WorkflowEditorController';

const release = (steps: unknown[], extra: Record<string, unknown> = {}) => ({ version: 3, kind: 'release', id: 'my-release', name: 'My release', steps, ...extra });

test('release drafts parse strictly, use their own catalog and a 10-step limit', () => {
  const draft = parseDraft(release([{ type: 'bumpVersion', bump: 'minor' }, { type: 'build', variant: 'release-aab' }, { type: 'verifySignature' }]));
  assert.equal(draft.kind, 'release'); assert.deepEqual(cloneDraft(draft), draft);
  assert.throws(() => parseDraft(release([{ type: 'build', variant: 'release-aab', command: 'gradle' }])), /Unknown field/);
  assert.throws(() => parseDraft(release([{ type: 'install', apkPath: '/x.apk' }])), /approved step/);
  assert.throws(() => parseDraft({ ...release([]), kind: 'device' }), /version 3 with kind release/);
  assert.throws(() => parseDraft(release(Array(11).fill({ type: 'verifySignature' }))), /at most 10/);
  assert.throws(() => parseDraft({ version: 1, id: 'x', name: 'x', steps: [{ type: 'bumpVersion', bump: 'build' }] }), /approved step/);
  assert.deepEqual(defaultStep('bumpVersion'), { type: 'bumpVersion', bump: 'build' }); assert.deepEqual(defaultStep('build'), { type: 'build', variant: 'release-aab' });
  assert.throws(() => addStep({ ...draft, steps: Array(10).fill({ type: 'verifySignature' }) }, 'build'), /release pipeline can contain at most 10 steps/);
});

test('validation points at the step that breaks the release order', () => {
  const issues = (steps: unknown[]) => validationIssues(parseDraft(release(steps))).map(issue => `${issue.field}: ${issue.message}`);
  assert.deepEqual(issues([{ type: 'verifySignature' }, { type: 'build', variant: 'release-aab' }]), ['steps.0: Verify signature needs a Build step before it.']);
  assert.deepEqual(issues([{ type: 'build', variant: 'release-aab' }, { type: 'bumpVersion', bump: 'build' }]), ['steps.1: Bump the version before building, so the outputs carry the new version.']);
  assert.deepEqual(issues([{ type: 'build', variant: 'release-apk' }, { type: 'build', variant: 'release-apk' }]), ['steps.1: The release-apk output is already built earlier in this pipeline.']);
  assert.deepEqual(issues([]), ['steps: Add at least one release step.']);
  for (const builtin of builtinReleasePipelines) assert.deepEqual(validationIssues(cloneDraft(builtin)), []);
  assert.deepEqual(validationIssues(parseDraft(release([{ type: 'verifySignature' }], { id: 'Bad Id' }))).map(issue => issue.field), ['id', 'steps.0']);
});

test('protocol and JSON transfer accept release pipelines without loosening device workflows', () => {
  assert.equal((parseEditorRequest({ version: 1, requestId: 'a', type: 'new', platform: 'release' }) as { platform?: string }).platform, 'release');
  assert.throws(() => parseEditorRequest({ version: 1, requestId: 'a', type: 'new', platform: 'desktop' }), /Choose Android, iOS or a release pipeline/);
  const edit = parseEditorRequest({ version: 1, requestId: 'b', type: 'edit', draft: release([{ type: 'verifySignature' }]) }) as { draft: WorkflowDraft };
  assert.equal(edit.draft.version, 3);
  const pipeline = builtinReleasePipelines[0];
  assert.deepEqual(decodeWorkflow(encodeWorkflow(pipeline)), pipeline);
  assert.equal(decodeWorkflow(JSON.stringify({ version: 1, id: 'a', name: 'A', steps: [{ type: 'metadata' }] })).version, 1);
  assert.throws(() => decodeWorkflow(JSON.stringify(release([{ type: 'shell' }]))), /Cannot import workflow: Unapproved release step/);
});

function setup(options: { withPipelines?: boolean; outcome?: Awaited<ReturnType<PipelinePorts['run']>> } = {}) {
  let savedWorkflows: unknown, savedPipelines: unknown;
  const store = new WorkflowStore({ get: () => savedWorkflows, set: async value => { savedWorkflows = value; } });
  const pipelineStore = new ReleasePipelineStore({ get: () => savedPipelines, set: async value => { savedPipelines = value; } });
  const events: EditorEvent[] = [], runs: ReleasePipeline[] = [];
  const updates: string[] = [];
  const ports: EditorPorts = { send: event => events.push(event), chooseApk: async () => undefined, importWorkflow: async () => undefined,
    exportWorkflow: async () => {}, confirmUpdate: async name => { updates.push(name); return true; }, confirmDiscard: async () => true, changed() {} };
  const pipelines: PipelinePorts = { store: pipelineStore, run: async (pipeline, onStep) => {
    runs.push(pipeline);
    if (options.outcome === undefined && 'outcome' in options) return undefined;
    onStep({ index: 0, type: pipeline.steps[0].type, state: 'running' });
    onStep({ index: 0, type: pipeline.steps[0].type, state: 'succeeded', message: '1.4 (10)' });
    return options.outcome ?? { state: 'succeeded', project: 'C:\\apps\\demo-app', steps: pipeline.steps.map(step => ({ type: step.type, state: 'succeeded', message: 'ok' })) };
  } };
  const controller = new WorkflowEditorController(store, { run: async () => undefined }, ports, options.withPipelines === false ? undefined : pipelines);
  let n = 0; const send = (type: string, extra = {}) => controller.handle({ version: 1, requestId: `t-${++n}`, type, ...extra });
  const last = (): EditorState => [...events].reverse().find((event): event is Extract<EditorEvent, { type: 'state' }> => event.type === 'state')!.state;
  const error = () => [...events].reverse().find((event): event is Extract<EditorEvent, { type: 'error' }> => event.type === 'error')?.message;
  return { controller, store, pipelineStore, events, runs, updates, send, last, error, saved: () => ({ savedWorkflows, savedPipelines }) };
}

test('the editor creates, saves, updates, duplicates and reopens release pipelines in their own store', async () => {
  const s = setup();
  await s.send('new', { templateId: 'release-aab-play' });
  let state = s.last(); assert.equal(state.draft.version, 3); assert.match(state.draft.id, /^pipeline-/); assert.equal(state.draft.steps.length, 3);
  assert.equal(state.executionUnavailable, undefined); assert.deepEqual(state.issues, []);
  await s.send('save');
  state = s.last(); assert.equal(s.pipelineStore.list().length, 1); assert.equal(s.saved().savedWorkflows, undefined);
  assert.ok(state.saved.some(item => item.name === 'Release · Release AAB for Google Play'));

  const id = state.draft.id;
  await s.send('edit', { draft: { ...state.draft, name: 'AAB with minor bump', steps: [{ type: 'bumpVersion', bump: 'minor' }, ...state.draft.steps.slice(1)] } });
  assert.equal(s.last().dirty, true);
  await s.send('save');
  assert.deepEqual(s.updates, ['AAB with minor bump']);
  assert.deepEqual(s.pipelineStore.list()[0].steps[0], { type: 'bumpVersion', bump: 'minor' }); assert.equal(s.pipelineStore.list()[0].id, id);

  await s.send('duplicate');
  assert.equal(s.pipelineStore.list().length, 2); assert.equal(s.last().draft.name, 'AAB with minor bump copy');
  await s.send('open', { id });
  assert.equal(s.last().openedId, id); assert.equal(s.last().draft.name, 'AAB with minor bump');

  await s.send('new', { platform: 'release' });
  assert.deepEqual(s.last().draft.steps, []); assert.equal(s.last().draft.name, 'New release pipeline');
});

test('running a pipeline from the editor streams steps and reports the project', async () => {
  const s = setup();
  await s.send('new', { templateId: 'release-apk' });
  await s.send('run');
  assert.equal(s.runs.length, 1); assert.equal(s.runs[0].steps[0].type, 'build');
  const execution = s.events.filter((event): event is Extract<EditorEvent, { type: 'execution' }> => event.type === 'execution');
  assert.deepEqual(execution.map(event => event.state), ['preparing', 'running', 'running', 'finished']);
  assert.equal(execution[2].step?.output?.message, '1.4 (10)');
  const finished = execution.at(-1)!.result!;
  assert.equal(finished.state, 'succeeded'); assert.equal(finished.serial, 'demo-app'); assert.equal(finished.steps.length, 2);
  assert.equal(s.last().busy, false);

  const failed = setup({ outcome: { state: 'failed', project: '/apps/demo', steps: [{ type: 'build', state: 'succeeded', message: 'ok' }, { type: 'verifySignature', state: 'failed', message: 'app-release.apk: debug key' }] } });
  await failed.send('new', { templateId: 'release-apk' }); await failed.send('run');
  const result = failed.events.filter((event): event is Extract<EditorEvent, { type: 'execution' }> => event.type === 'execution').at(-1)!.result!;
  assert.equal(result.state, 'failed'); assert.equal(result.error, 'app-release.apk: debug key');

  const declined = setup({ outcome: undefined });
  await declined.send('new', { templateId: 'release-apk' }); await declined.send('run');
  const end = declined.events.filter((event): event is Extract<EditorEvent, { type: 'execution' }> => event.type === 'execution').at(-1)!;
  assert.equal(end.state, 'finished'); assert.equal(end.result, undefined);
});

test('without pipeline support the editor refuses release drafts, and device workflows never reach the pipeline store', async () => {
  const s = setup({ withPipelines: false });
  await s.send('new', { platform: 'release' });
  assert.match(s.error()!, /Release pipelines are unavailable/);
  assert.equal(s.last().draft.version, 1);

  const both = setup();
  await both.send('new', { templateId: 'debug-snapshot' }); await both.send('save');
  assert.equal(both.store.list().length, 1); assert.equal(both.pipelineStore.list().length, 0);
  assert.equal(both.last().draft.version, 1);
});
