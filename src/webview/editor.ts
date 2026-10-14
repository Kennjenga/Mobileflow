import { addStep, catalogFor, cloneDraft, moveStep, removeStep } from '../editor/state.js';
import type { WorkflowDraft } from '../editor/state.js';
import type { EditorEvent, EditorState } from '../editor/protocol.js';
declare function acquireVsCodeApi(): { postMessage(message: unknown): void; setState(state: unknown): void };
const vscode = acquireVsCodeApi();
const app = document.getElementById('app')!;
app.innerHTML = `<header><div><p class="eyebrow">MOBILEFLOW</p><h1>Workflow builder</h1><p>Build Android jobs or prepare iOS plans. Review the target before running.</p></div><span id="save-status" class="badge">Loading</span></header>
<nav aria-label="Workflow actions"><button id="new">New</button><select id="templates" aria-label="Workflow template"><option value="">Choose template</option><option value="install-launch">Install &amp; Launch</option><option value="restart-inspect">Restart &amp; Inspect</option><option value="debug-snapshot">Debug Snapshot</option></select><select id="saved" aria-label="Saved workflow"><option value="">Open saved workflow</option></select><button id="save">Save</button><button id="duplicate">Duplicate</button><button id="import">Import JSON</button><button id="export">Export JSON</button><button id="run" class="primary">Run workflow</button><button id="cancel" disabled>Cancel run</button></nav>
<section class="identity" aria-label="Workflow details"><label>Platform<select id="platform" aria-label="Workflow platform"><option value="android">Android</option><option value="ios">iOS (planning only)</option></select><small>Choosing another platform creates a new draft.</small></label><label>Workflow name<input id="name" maxlength="100"></label><label>Workflow id<input id="identity" maxlength="64"><small>Fixed after saving. Duplicate to create another workflow.</small></label></section><p id="platform-note" role="status"></p>
<p id="error" role="alert"></p><section id="validation" aria-live="polite"><h2>Check your workflow</h2><ul id="issues"></ul></section>
<div class="layout"><aside><h2>Add a step</h2><p id="catalog-note">Only approved actions are available.</p><div id="catalog"></div></aside><section><h2>Steps <span id="step-count"></span></h2><p id="empty">Add a step to start. Jobs run from top to bottom.</p><ol id="steps"></ol></section><section><h2>Step settings</h2><div id="parameters"><p>Select a step to configure it.</p></div></section></div>
<section class="execution" aria-live="polite"><h2>Execution</h2><p id="execution-status">No run started.</p><ol id="results"></ol><p>Cancel stops remaining work; it cannot undo device changes. Screenshots and logs stay in local MobileFlow storage and may contain private information.</p></section>`;
const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
let state: EditorState | undefined, draft: WorkflowDraft | undefined, selected = -1, counter = 0, error = '', running = false;
const requests = new Map<string, string>();
function send(type: string, extra: Record<string, unknown> = {}): void {
  const requestId = `ui-${++counter}`; requests.set(requestId, type); error = ''; refresh(); vscode.postMessage({ version: 1, requestId, type, ...extra });
}
function persist(): void { if (draft && state) vscode.setState({ draft, openedId: state.openedId, baseFingerprint: state.baseFingerprint }); }
function edit(): void { if (!draft) return; persist(); send('edit', { draft }); }
function text(tag: string, content: string): HTMLElement { const item = document.createElement(tag); item.textContent = content; return item; }
function button(label: string, action: () => void, disabled = false): HTMLButtonElement { const item = document.createElement('button'); item.textContent = label; item.disabled = disabled; item.addEventListener('click', action); return item; }
function refresh(): void {
  el('error').textContent = error;
  const busy = !state || running || !!state.busy;
  for (const id of ['new', 'templates', 'saved', 'import', 'platform']) (el(id) as HTMLButtonElement).disabled = busy;
  for (const id of ['save', 'duplicate', 'export', 'run']) (el(id) as HTMLButtonElement).disabled = busy || !state || !!state.issues.length;
  (el('run') as HTMLButtonElement).disabled ||= !!state?.executionUnavailable;
  el('run').title = state?.executionUnavailable ?? 'Review and run on the explicitly selected Android device';
  el('platform-note').textContent = state?.executionUnavailable ?? '';
  (el('cancel') as HTMLButtonElement).disabled = !busy;
  (el('name') as HTMLInputElement).disabled = busy;
  (el('identity') as HTMLInputElement).disabled = busy || !!state?.openedId;
  el('save-status').textContent = !state ? 'Loading' : busy ? 'Running' : state.dirty ? 'Unsaved edits' : state.openedId ? 'Saved' : 'Draft';
  el('issues').replaceChildren(...(state?.issues ?? []).map(issue => text('li', `${issue.field.startsWith('steps.') ? `Step ${Number(issue.field.split('.')[1]) + 1}` : issue.field}: ${issue.message}`)));
  el('validation').hidden = !state?.issues.length;
  for (const control of el('catalog').querySelectorAll('button')) control.disabled = busy || (draft?.steps.length ?? 0) >= 20;
  for (const control of el('steps').querySelectorAll('button')) control.disabled = busy || control.dataset.boundary === 'true';
  for (const control of el('parameters').querySelectorAll('input,button')) (control as HTMLInputElement).disabled = busy;
}
function render(): void {
  if (!draft || !state) return;
  const stepCatalog = catalogFor(draft);
  el<HTMLSelectElement>('platform').value = draft.version === 2 ? 'ios' : 'android';
  const templates = draft.version === 2 ? [['ios-device-identity', 'iOS Device Identity']] : [['install-launch', 'Install & Launch'], ['restart-inspect', 'Restart & Inspect'], ['debug-snapshot', 'Debug Snapshot']];
  el<HTMLSelectElement>('templates').replaceChildren(new Option('Choose template', ''), ...templates.map(([id, label]) => new Option(label, id)));
  el('catalog').replaceChildren(...stepCatalog.map(entry => {
    const add = button(entry.label, () => { if (!draft) return; draft = addStep(draft, entry.type); selected = draft.steps.length - 1; render(); edit(); }); add.title = entry.description; return add;
  }));
  el('catalog-note').textContent = draft.version === 2 ? 'Device identity is available for planning. Deployment and execution are unavailable.' : 'Only these six actions are available.';
  (el('name') as HTMLInputElement).value = draft.name; (el('identity') as HTMLInputElement).value = draft.id;
  const saved = el<HTMLSelectElement>('saved'); saved.replaceChildren(new Option('Open saved workflow', ''), ...state.saved.map(item => new Option(item.name, item.id)));
  el('step-count').textContent = `${draft.steps.length}/20`; el('empty').hidden = !!draft.steps.length;
  selected = Math.min(selected, draft.steps.length - 1); if (selected < 0 && draft.steps.length) selected = 0;
  const rows = draft.steps.map((step, index) => {
    const row = document.createElement('li'); if (selected === index) row.className = 'selected';
    const choose = button(`${index + 1}. ${stepCatalog.find(item => item.type === step.type)!.label}`, () => { selected = index; render(); }); choose.className = 'step-title'; choose.setAttribute('aria-current', String(selected === index)); row.append(choose);
    const controls = document.createElement('div'); controls.className = 'step-actions';
    const up = button('Move up', () => { draft = moveStep(draft!, index, index - 1); selected = index - 1; render(); edit(); }, index === 0); up.dataset.boundary = String(index === 0);
    const down = button('Move down', () => { draft = moveStep(draft!, index, index + 1); selected = index + 1; render(); edit(); }, index === draft!.steps.length - 1); down.dataset.boundary = String(index === draft!.steps.length - 1);
    controls.append(up, down, button('Remove', () => { draft = removeStep(draft!, index); selected = Math.min(index, draft.steps.length - 1); render(); edit(); })); row.append(controls); return row;
  }); el('steps').replaceChildren(...rows);
  const parameters = el('parameters'); parameters.replaceChildren(); const step = draft.steps[selected];
  if (!step) parameters.append(text('p', 'Select a step to configure it.'));
  else {
    parameters.append(text('p', stepCatalog.find(item => item.type === step.type)!.description));
    const field = (title: string, key: 'apkPath' | 'packageId' | 'activity' | 'lines', hint: string) => {
      const label = document.createElement('label'); label.append(text('span', title)); const input = document.createElement('input'); input.value = String(step[key] ?? ''); input.placeholder = hint; input.setAttribute('aria-label', title);
      if (key === 'lines') { input.type = 'number'; input.min = '1'; input.max = '1000'; input.step = '1'; }
      else input.maxLength = key === 'apkPath' ? 32768 : 255;
      input.addEventListener('input', () => { const current = draft!.steps[selected]; if (key === 'lines') current.lines = Number(input.value); else if (key === 'activity' && !input.value) delete current.activity; else current[key] = input.value; edit(); });
      label.append(input); parameters.append(label);
    };
    if (step.type === 'install') { field('Local APK path', 'apkPath', 'Choose an APK on this computer'); parameters.append(button('Browse APK', () => send('pickApk', { index: selected }))); }
    if (step.type === 'launch' || step.type === 'stop') field('Android package', 'packageId', 'com.example.app');
    if (step.type === 'launch') field('Activity (optional)', 'activity', '.MainActivity or leave blank');
    if (step.type === 'logs') field('Recent log entries', 'lines', '1–1000');
    if (step.type === 'metadata' || step.type === 'screenshot' || step.type === 'deviceIdentity') parameters.append(text('p', 'This step has no parameters.'));
  }
  persist(); refresh();
}
for (const id of ['save', 'duplicate', 'import', 'export', 'run', 'cancel']) el(id).addEventListener('click', () => send(id));
el('new').addEventListener('click', () => send('new', { platform: draft?.version === 2 ? 'ios' : 'android' }));
el<HTMLSelectElement>('platform').addEventListener('change', event => send('new', { platform: (event.target as HTMLSelectElement).value }));
el<HTMLSelectElement>('templates').addEventListener('change', event => { const select = event.target as HTMLSelectElement; if (select.value) send('new', { templateId: select.value }); select.value = ''; });
el<HTMLSelectElement>('saved').addEventListener('change', event => { const select = event.target as HTMLSelectElement; if (select.value) send('open', { id: select.value }); });
el<HTMLInputElement>('name').addEventListener('input', event => { if (draft) { draft.name = (event.target as HTMLInputElement).value; edit(); } });
el<HTMLInputElement>('identity').addEventListener('input', event => { if (draft) { draft.id = (event.target as HTMLInputElement).value; edit(); } });
window.addEventListener('message', (message: MessageEvent<EditorEvent>) => {
  const event = message.data; if (!event || typeof event !== 'object') return;
  if (event.type === 'state') {
    const action = requests.get(event.requestId); requests.delete(event.requestId); state = event.state;
    if (action === 'edit') { refresh(); } else { draft = cloneDraft(state.draft); render(); }
    if (action === 'ready' && state.execution) {
      const execution = state.execution; running = execution.state !== 'finished';
      el('execution-status').textContent = execution.result ? `${execution.result.state} on ${execution.result.serial}${execution.result.error ? ` — ${execution.result.error}` : ''}` : execution.serial ? `Running on ${execution.serial}` : execution.state === 'preparing' ? 'Preparing — review the native device confirmation.' : 'Run was not started.';
      el('results').replaceChildren(...execution.steps.map(step => { const row = text('li', `${step.index + 1}. ${step.type}: ${step.state}${step.error ? ` — ${step.error}` : ''}`); row.id = `result-${step.index}`; return row; }));
    }
    if (!state.busy) running = false; refresh();
  } else if (event.type === 'error') { requests.delete(event.requestId); error = event.message; running = false; refresh(); }
  else if (event.type === 'execution') {
    running = event.state !== 'finished';
    if (event.state === 'preparing') { el('results').replaceChildren(); el('execution-status').textContent = 'Preparing — review the native device confirmation.'; }
    if (event.serial) el('execution-status').textContent = `Running on ${event.serial}`;
    if (event.step) {
      const index = event.step.index; let row = document.getElementById(`result-${index}`);
      if (!row) { row = text('li', ''); row.id = `result-${index}`; el('results').append(row); }
      row.textContent = `${index + 1}. ${event.step.type}: ${event.step.state}${event.step.error ? ` — ${event.step.error}` : ''}${event.step.output?.artifact ? ` — ${event.step.output.artifact}` : ''}`;
    }
    if (event.state === 'finished') {
      const result = event.result; el('execution-status').textContent = result ? `${result.state} on ${result.serial}${result.error ? ` — ${result.error}` : ''}` : 'Run was not started.';
      if (result && draft) for (let i = result.steps.length; i < draft.steps.length; i++) el('results').append(text('li', `${i + 1}. ${draft.steps[i].type}: skipped`));
    }
    refresh();
  }
});
send('ready');
