import { addStep, catalogFor, cloneDraft, moveStep, removeStep, stepLimit } from '../editor/state.js';
import type { WorkflowDraft } from '../editor/state.js';
import type { EditorEvent, EditorState } from '../editor/protocol.js';
declare function acquireVsCodeApi(): { postMessage(message: unknown): void; setState(state: unknown): void };
const vscode = acquireVsCodeApi();
const app = document.getElementById('app')!;
app.innerHTML = `<header class="page-header"><div><p class="eyebrow">MOBILEFLOW / AUTOMATION</p><h1>Workflow builder</h1><p>Turn repeatable tasks into a sequence you can review and run.</p></div><span id="save-status" class="badge" role="status">Loading</span></header>
<div class="journey" aria-label="How workflows work"><span><b>1</b> Build your sequence</span><span><b>2</b> Configure each step</span><span><b>3</b> Review the device &amp; run</span></div>
<nav class="toolbar" aria-label="Workflow actions"><div class="toolbar-group"><button id="new">New workflow</button><select id="templates" aria-label="Workflow template"><option value="">Start from a template…</option></select><select id="saved" aria-label="Saved workflow"><option value="">Open saved workflow…</option></select></div><div class="toolbar-group"><button id="save">Save</button><button id="run" class="primary">Review &amp; run</button><button id="cancel" disabled>Cancel run</button></div></nav>
<section class="identity panel" aria-label="Workflow details"><label>Workflow name<input id="name" maxlength="100" placeholder="Give this workflow a name"></label><label>Platform<select id="platform" aria-label="Workflow platform"><option value="android">Android</option><option value="ios">iOS · planning only</option><option value="release">Release pipeline · project</option></select><small>Switching platform starts a new draft.</small></label><details class="advanced"><summary>Workflow ID &amp; file options</summary><div class="advanced-content"><label>Workflow ID<input id="identity" maxlength="64"><small>Fixed after saving. Duplicate to create another workflow.</small></label><div class="toolbar-group"><button id="duplicate">Duplicate</button><button id="import">Import JSON</button><button id="export">Export JSON</button></div></div></details></section>
<p id="platform-note" class="notice" role="status"></p><p id="error" class="notice" role="alert"></p><section id="validation" aria-live="polite"><h2>A few things to finish</h2><ul id="issues"></ul></section>
<div class="layout"><aside class="panel library"><p class="eyebrow">STEP LIBRARY</p><h2>Add an action</h2><p id="catalog-note">Choose an action to add it to the end.</p><div id="catalog"></div></aside><section class="panel sequence" aria-label="Workflow sequence"><div class="section-heading"><div><p class="eyebrow">YOUR SEQUENCE</p><h2>Workflow steps</h2></div><span id="step-count" class="badge"></span></div><p class="section-hint">Steps run in order, from top to bottom. Select one to edit.</p><div id="empty" class="empty-state"><span class="empty-symbol" aria-hidden="true">＋</span><h3>Your next routine starts here</h3><p>Add an action from the library or start with a ready-made sequence.</p><div id="starters"></div></div><ol id="steps"></ol></section><section class="panel inspector" aria-label="Selected step settings"><p class="eyebrow">STEP SETTINGS</p><h2 id="settings-title">Make it yours</h2><div id="parameters"><p>Select a step to configure it.</p></div></section></div>
<section class="execution panel" aria-labelledby="execution-title"><div class="section-heading"><div><p class="eyebrow">RUN ACTIVITY</p><h2 id="execution-title">Execution</h2></div><span id="run-state" class="badge">Not started</span></div><p id="execution-status">When you’re ready, choose Review &amp; run. You’ll confirm the exact device before execution.</p><ol id="results"></ol><details class="run-help"><summary>Device selection, cancellation &amp; saved output</summary><p>Select an online Android device in the MobileFlow sidebar first. The confirmation shows the target and planned steps. Cancellation stops remaining work and cannot undo completed device changes. Screenshots and logs stay in local MobileFlow storage and may contain private information.</p></details></section>`;
const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
let state: EditorState | undefined, draft: WorkflowDraft | undefined, selected = -1, counter = 0, error = '', running = false, runState = 'Not started';
const requests = new Map<string, string>();
function send(type: string, extra: Record<string, unknown> = {}): void {
  const requestId = `ui-${++counter}`; requests.set(requestId, type); error = ''; refresh(); vscode.postMessage({ version: 1, requestId, type, ...extra });
}
function persist(): void { if (draft && state) vscode.setState({ draft, openedId: state.openedId, baseFingerprint: state.baseFingerprint }); }
function edit(): void { if (!draft) return; persist(); send('edit', { draft }); }
function text(tag: string, content: string): HTMLElement { const item = document.createElement(tag); item.textContent = content; return item; }
function button(label: string, action: () => void, disabled = false): HTMLButtonElement { const item = document.createElement('button'); item.textContent = label; item.disabled = disabled; item.addEventListener('click', action); return item; }
function stepSummary(step: WorkflowDraft['steps'][number]): string {
  switch (step.type) {
    case 'install': return step.apkPath?.split(/[\\/]/).pop() || 'Choose a local APK';
    case 'launch': return step.packageId || 'Use app identity from preceding APK';
    case 'stop': return step.packageId || 'Use app identity from preceding APK';
    case 'logs': return `${step.lines ?? 200} recent log entries`;
    case 'metadata': return 'Model and Android version';
    case 'screenshot': return 'PNG saved to local run storage';
    case 'deviceIdentity': return 'Planning only · execution unavailable';
    case 'bumpVersion': return step.bump === 'build' || !step.bump ? 'Raise versionCode only' : `Raise the ${step.bump} version and versionCode`;
    case 'build': return step.variant === 'release-apk' ? 'Release APK' : 'Release AAB for Google Play';
    case 'verifySignature': return 'Every output must be signed with a release key';
  }
}
const releaseTemplates = [['release-aab-play', 'Release AAB for Google Play'], ['release-apk', 'Release APK'], ['release-patch-both', 'Patch release (APK + AAB)']];
const platformOf = (value: WorkflowDraft | undefined) => value?.version === 3 ? 'release' : value?.version === 2 ? 'ios' : 'android';
function refresh(): void {
  el('error').textContent = error;
  const busy = !state || running || !!state.busy;
  for (const id of ['new', 'templates', 'saved', 'import', 'platform']) (el(id) as HTMLButtonElement).disabled = busy;
  for (const id of ['save', 'duplicate', 'export', 'run']) (el(id) as HTMLButtonElement).disabled = busy || !state || !!state.issues.length;
  (el('run') as HTMLButtonElement).disabled ||= !!state?.executionUnavailable;
  el('run').title = state?.executionUnavailable ?? (draft?.version === 3 ? 'Choose a project folder and review every step before anything runs' : 'Review and run on the explicitly selected Android device');
  el('platform-note').textContent = state?.executionUnavailable ?? '';
  (el('cancel') as HTMLButtonElement).disabled = !(running || state?.busy);
  (el('name') as HTMLInputElement).disabled = busy;
  (el('identity') as HTMLInputElement).disabled = busy || !!state?.openedId;
  el('run-state').textContent = running || state?.busy ? 'In progress' : runState;
  el('save-status').textContent = !state ? 'Loading' : busy ? 'Running' : state.dirty ? 'Unsaved edits' : state.openedId ? 'Saved' : 'Draft';
  el('issues').replaceChildren(...(state?.issues ?? []).map(issue => text('li', `${issue.field.startsWith('steps.') ? `Step ${Number(issue.field.split('.')[1]) + 1}` : issue.field}: ${issue.message}`)));
  el('validation').hidden = !state?.issues.length;
  for (const control of el('starters').querySelectorAll('button')) control.disabled = busy;
  for (const control of el('catalog').querySelectorAll('button')) control.disabled = busy || (draft?.steps.length ?? 0) >= (draft ? stepLimit(draft) : 20);
  for (const control of el('steps').querySelectorAll('button')) control.disabled = busy || control.dataset.boundary === 'true';
  for (const control of el('parameters').querySelectorAll('input,button,select')) (control as HTMLInputElement).disabled = busy;
}
function render(): void {
  if (!draft || !state) return;
  const stepCatalog = catalogFor(draft);
  el<HTMLSelectElement>('platform').value = platformOf(draft);
  const templates = draft.version === 3 ? releaseTemplates : draft.version === 2 ? [['ios-device-identity', 'iOS Device Identity']] : [['install-launch', 'Install & Launch'], ['restart-inspect', 'Restart & Inspect'], ['debug-snapshot', 'Debug Snapshot']];
  el<HTMLSelectElement>('templates').replaceChildren(new Option('Start from a template…', ''), ...templates.map(([id, label]) => new Option(label, id)));
  el('catalog').replaceChildren(...stepCatalog.map(entry => {
    const add = button('', () => { if (!draft) return; draft = addStep(draft, entry.type); selected = draft.steps.length - 1; render(); edit(); }); add.className = 'catalog-action'; add.setAttribute('aria-label', `Add ${entry.label}`); add.append(text('strong', entry.label), text('small', entry.description)); return add;
  }));
  el('catalog-note').textContent = draft.version === 3 ? 'Release steps run on a project folder you choose when you run the pipeline. Bump the version before building; verify after building.'
    : draft.version === 2 ? 'Device identity is available for planning. Deployment and execution are unavailable.' : 'Choose an action to add it to the end.';
  (el('name') as HTMLInputElement).value = draft.name; (el('identity') as HTMLInputElement).value = draft.id;
  const saved = el<HTMLSelectElement>('saved'); saved.replaceChildren(new Option('Open saved workflow…', ''), ...state.saved.map(item => new Option(item.name, item.id)));
  el('starters').replaceChildren(...templates.map(([templateId, label]) => button(label, () => send('new', { templateId }))));
  el('step-count').textContent = `${draft.steps.length} / ${stepLimit(draft)}`; el('empty').hidden = !!draft.steps.length;
  selected = Math.min(selected, draft.steps.length - 1); if (selected < 0 && draft.steps.length) selected = 0;
  const rows = draft.steps.map((step, index) => {
    const row = document.createElement('li'); if (selected === index) row.className = 'selected';
    const choose = button('', () => { selected = index; render(); }); choose.className = 'step-title'; choose.setAttribute('aria-current', String(selected === index)); const number = text('span', String(index + 1)); number.className = 'step-number';
    const caption = text('span', ''); caption.className = 'step-caption'; caption.append(text('strong', stepCatalog.find(item => item.type === step.type)!.label), text('small', stepSummary(step)));
    choose.append(number, caption); row.append(choose);
    const controls = document.createElement('div'); controls.className = 'step-actions';
    const up = button('Move up', () => { draft = moveStep(draft!, index, index - 1); selected = index - 1; render(); edit(); }, index === 0); up.dataset.boundary = String(index === 0); up.setAttribute('aria-label', `Move step ${index + 1} up`);
    const down = button('Move down', () => { draft = moveStep(draft!, index, index + 1); selected = index + 1; render(); edit(); }, index === draft!.steps.length - 1); down.dataset.boundary = String(index === draft!.steps.length - 1); down.setAttribute('aria-label', `Move step ${index + 1} down`);
    controls.append(up, down, button('Remove', () => { draft = removeStep(draft!, index); selected = Math.min(index, draft.steps.length - 1); render(); edit(); })); row.append(controls); return row;
  }); el('steps').replaceChildren(...rows);
  const parameters = el('parameters'); parameters.replaceChildren(); const step = draft.steps[selected];
  el('settings-title').textContent = step ? `${selected + 1}. ${stepCatalog.find(item => item.type === step.type)!.label}` : 'Make it yours';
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
    if (step.type === 'launch' || step.type === 'stop') field('Android application ID (blank = preceding APK)', 'packageId', 'Auto from APK, or com.example.app');
    if (step.type === 'launch') field('Activity (optional)', 'activity', '.MainActivity or leave blank');
    if (step.type === 'logs') field('Recent log entries', 'lines', '1–1000');
    if (step.type === 'metadata' || step.type === 'screenshot' || step.type === 'deviceIdentity' || step.type === 'verifySignature') parameters.append(text('p', 'Ready to use. No additional settings needed.'));
    // Release choices are fixed lists, so they use dropdowns instead of free text.
    const choice = (title: string, key: 'bump' | 'variant', options: [string, string][]) => {
      const label = document.createElement('label'); label.append(text('span', title));
      const select = document.createElement('select'); select.setAttribute('aria-label', title);
      select.append(...options.map(([value, caption]) => new Option(caption, value)));
      select.value = step[key] ?? options[0][0];
      select.addEventListener('change', () => { draft!.steps[selected][key] = select.value; edit(); });
      label.append(select); parameters.append(label);
    };
    if (step.type === 'bumpVersion') choice('What to raise', 'bump', [['build', 'versionCode only (build number)'], ['patch', 'Patch version, e.g. 1.2.3 → 1.2.4'], ['minor', 'Minor version, e.g. 1.2.3 → 1.3.0'], ['major', 'Major version, e.g. 1.2.3 → 2.0.0']]);
    if (step.type === 'build') choice('Output', 'variant', [['release-aab', 'Release AAB (Google Play)'], ['release-apk', 'Release APK']]);
  }
  persist(); refresh();
}
for (const id of ['save', 'duplicate', 'import', 'export', 'run', 'cancel']) el(id).addEventListener('click', () => send(id));
el('new').addEventListener('click', () => send('new', { platform: platformOf(draft) }));
el<HTMLSelectElement>('platform').addEventListener('change', event => send('new', { platform: (event.target as HTMLSelectElement).value }));
el<HTMLSelectElement>('templates').addEventListener('change', event => { const select = event.target as HTMLSelectElement; if (select.value) send('new', { templateId: select.value }); select.value = ''; });
el<HTMLSelectElement>('saved').addEventListener('change', event => { const select = event.target as HTMLSelectElement; if (select.value) send('open', { id: select.value }); });
el<HTMLInputElement>('name').addEventListener('input', event => { if (draft) { draft.name = (event.target as HTMLInputElement).value; edit(); } });
el<HTMLInputElement>('identity').addEventListener('input', event => { if (draft) { draft.id = (event.target as HTMLInputElement).value; edit(); } });
window.addEventListener('message', (message: MessageEvent<EditorEvent>) => {
  const event = message.data; if (!event || typeof event !== 'object') return;
  if (event.type === 'state') {
    const action = requests.get(event.requestId); requests.delete(event.requestId); state = event.state;
    if (action === 'edit') {
      el('steps').querySelectorAll('.step-caption small').forEach((caption, index) => { if (draft?.steps[index]) caption.textContent = stepSummary(draft.steps[index]); });
      refresh();
    } else { draft = cloneDraft(state.draft); render(); }
    if (action === 'ready' && state.execution) {
      const execution = state.execution; runState = execution.result?.state ?? 'Not started'; running = execution.state !== 'finished';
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
      row.dataset.state = event.step.state;
      row.textContent = `${index + 1}. ${event.step.type}: ${event.step.state}${event.step.error ? ` — ${event.step.error}` : ''}${event.step.output?.artifact ? ` — ${event.step.output.artifact}` : ''}`;
    }
    if (event.state === 'finished') {
      const result = event.result; runState = result?.state ?? 'Not started'; el('execution-status').textContent = result ? `${result.state} on ${result.serial}${result.error ? ` — ${result.error}` : ''}` : 'Run was not started.';
      if (result && draft) for (let i = result.steps.length; i < draft.steps.length; i++) el('results').append(text('li', `${i + 1}. ${draft.steps[i].type}: skipped`));
    }
    refresh();
  }
});
send('ready');
