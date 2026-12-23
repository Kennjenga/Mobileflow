import { test } from 'node:test';
import assert from 'node:assert/strict';
import Module from 'node:module';
import { mkdirSync, writeFileSync, chmodSync, readFileSync, existsSync } from 'node:fs';
import { mkdtemp as createTempDirectory, realpath, mkdir, writeFile, chmod, rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash, generateKeyPairSync } from 'node:crypto';
import type { BuildPlan } from '../src/build/projectBuild';
import { CommandCancelled } from '../src/utils/processRunner';
// Match the canonical paths used by the build controller, including macOS
// /var aliases and Windows short-name temporary directories on hosted CI.
async function mkdtemp(prefix: string): Promise<string> { return realpath(await createTempDirectory(prefix)); }
const processListeners = new Set<(event: any) => void>(), endListeners = new Set<(event: any) => void>();
let executions: any[] = [], terminateCount = 0, executeError = false;
class Execution { constructor(public command: unknown, public args: unknown, public options: unknown) {} }
class Task { group: unknown; presentationOptions: unknown; constructor(public definition: any, public scope: unknown, public name: string, public source: string, public execution: unknown) {} }
let selectedFolders: string[] | undefined;
let projectPicker: ((items: any[]) => any) | undefined;
let lastOpenOptions: any;
let lastWarningDetail = '';
let configuredSdk: string | undefined;
let selectedFolder = '', approval: string | undefined, afterApproval: (() => void) | undefined;
let autoExit: number | null = null;
let approvals: (string | undefined)[] = [];
let beforeTaskExit: ((task: Task) => void) | undefined;
const errors: string[] = [], notices: string[] = [], opened: string[] = [];
let inputs: (string | undefined)[] = [];
const invoked: {command: string; args: unknown[]}[] = [];
class Emitter { event = () => ({dispose(){}}); fire() {} dispose() {} }
const vscode = {
  TreeItemCollapsibleState: { Expanded: 2, None: 0 }, EventEmitter: Emitter, TreeItem: class { description?: string; iconPath: unknown; command: unknown; tooltip: unknown; constructor(public label: string) {} }, ThemeIcon: class { constructor(public id: string) {} },
  env: {remoteName: undefined as string | undefined, openExternal: async (uri: unknown) => { opened.push(String(uri)); return true; }}, workspace: {isTrusted:true,workspaceFolders:[],getConfiguration:()=>({get:()=>configuredSdk})},
  Uri: {file:(fsPath:string)=>({scheme:'file',fsPath}),parse:(value:string)=>value}, commands: {executeCommand:async(command: string, ...args: unknown[])=>{invoked.push({command,args});}},
  window: {
    showOpenDialog: async(options: any) => {lastOpenOptions=options;return selectedFolders ? selectedFolders.map(fsPath=>({scheme:'file',fsPath})) : selectedFolder ? [{scheme:'file',fsPath:selectedFolder}] : undefined;},
    showQuickPick: async(items: any[])=>projectPicker ? projectPicker(items) : items[0],
    showWarningMessage: async (_message: string, options: {detail:string})=>{lastWarningDetail=options.detail;assert.ok(options.detail.includes(selectedFolder)); afterApproval?.();return approvals.length ? approvals.shift() : approval;},
    showInformationMessage:async(message:string)=>{notices.push(message);return undefined;},
    showErrorMessage:async(message:string)=>{errors.push(message);return undefined;},
    showInputBox:async(options:any)=>{const value=inputs.length?inputs.shift():options?.value;const invalid=value!==undefined&&options?.validateInput?.(value);if(invalid)throw new Error(`Invalid input: ${invalid}`);return value;},
    withProgress:async(_options:unknown,task:(progress:any,token:any)=>Promise<unknown>)=>task({report(){}},{onCancellationRequested(){}})
  },
  ProgressLocation: { Notification: 15 }, ProcessExecution: Execution, ShellExecution: Execution, Task, ShellQuoting: { Strong: 1 }, TaskScope: { Global: 1 }, TaskGroup: { Build: 1 }, TaskRevealKind: { Always: 1 }, TaskPanelKind: { Dedicated: 1 },
  tasks: {
    onDidEndTaskProcess: (listener: (event: any) => void) => { processListeners.add(listener); return { dispose: () => processListeners.delete(listener) }; },
    onDidEndTask: (listener: (event: any) => void) => { endListeners.add(listener); return { dispose: () => endListeners.delete(listener) }; },
    executeTask: async (task: Task) => {
      if (executeError) throw Error('Task could not start');
      const execution = { task, terminate() { terminateCount++; for (const listener of endListeners) listener({ execution }); } };
      executions.push(execution); if(autoExit !== null) {const exit=autoExit;setImmediate(()=>{beforeTaskExit?.(task);finish(execution,exit);});} return execution;
    }
  }
};
const loader = Module as unknown as { _load: (id: string, ...args: unknown[]) => unknown }, original = loader._load;
loader._load = (id, ...args) => id === 'vscode' ? vscode : original.call(Module, id, ...args);
const { BuildTaskRunner } = require('../src/build/BuildTaskRunner') as typeof import('../src/build/BuildTaskRunner'); loader._load = original;
loader._load = (id, ...args) => id === 'vscode' ? vscode : original.call(Module, id, ...args);
const { ProjectBuildController } = require('../src/build/ProjectBuildController') as typeof import('../src/build/ProjectBuildController'); loader._load = original;
function allRows(controller: InstanceType<typeof ProjectBuildController>) { return controller.getChildren(undefined).flatMap(parent=>[parent,...controller.getChildren(parent)]); }
const plan: BuildPlan = { root: '/tmp/app with spaces', directory: '/tmp/app with spaces/android', kind: 'Native Android', command: '/tmp/app with spaces/android/gradlew', args: ['assembleDebug'], shell: false };
const finish = (execution: any, exitCode: number | undefined) => { for (const listener of processListeners) listener({ execution, exitCode }); };

test('build tasks pass paths as data, wait for their own exit code and remove listeners', async () => {
  const runner = new BuildTaskRunner(); const result = runner.run(plan); await Promise.resolve(); const execution = executions.at(-1);
  assert.equal(execution.task.execution.command, plan.command); assert.equal(execution.task.execution.options.cwd, plan.directory);
  assert.deepEqual(execution.task.execution.args, ['assembleDebug']);
  finish({ task: { definition: { runId: 'unrelated' } } }, 8);
  finish(execution, 0); await result;
  assert.equal(processListeners.size, 0); assert.equal(endListeners.size, 0); runner.dispose();
});
test('failed, unknown and startup-failed task results cannot become successful builds', async () => {
  const runner = new BuildTaskRunner();
  for (const exit of [1, undefined]) { const result = runner.run(plan); await Promise.resolve(); finish(executions.at(-1), exit); await assert.rejects(result, /failed|confirmed exit code/); }
  executeError = true; try { await assert.rejects(runner.run(plan), /could not start/); } finally { executeError = false; runner.dispose(); }
  assert.equal(processListeners.size, 0); assert.equal(endListeners.size, 0);
});
test('cancellation, duplicate runs and disposal affect only the owned build task', async () => {
  const runner = new BuildTaskRunner(); const before = terminateCount; const result = runner.run(plan); await Promise.resolve();
  await assert.rejects(runner.run(plan), /already running/); runner.cancel(); await assert.rejects(result, CommandCancelled); assert.equal(terminateCount, before + 1);
  const retry = runner.run(plan); await Promise.resolve(); runner.dispose(); await assert.rejects(retry, CommandCancelled);
  await assert.rejects(runner.run(plan), /stopped/); assert.equal(processListeners.size, 0);
});
test('Windows batch tasks use structured arguments and never interpolate a project path into shell text', async () => {
  const runner = new BuildTaskRunner(); const result = runner.run({ ...plan, command: '.\\gradlew.bat', shell: true }); await Promise.resolve();
  const execution = executions.at(-1); assert.deepEqual(execution.task.execution.command, { value: '.\\gradlew.bat', quoting: 1 }); assert.equal(execution.task.execution.options.cwd, plan.directory);
  assert.deepEqual(execution.task.execution.args, [{value:'assembleDebug',quoting:1}]); finish(execution, 0); await result; runner.dispose();
});

test('project build UI enforces local trust, exact-folder approval and confirmed exit status', async () => {
  const root = await mkdtemp(join(tmpdir(),'MobileFlow reviewed app-'));
  await mkdir(join(root,'app/build/outputs/apk/debug'),{recursive:true});
  await writeFile(join(root,'settings.gradle'),'');await writeFile(join(root,'gradlew'),'#!/bin/sh\nexit 0');await chmod(join(root,'gradlew'),0o755);
  await writeFile(join(root,'gradlew.bat'),'@exit /b 0');await writeFile(join(root,'app/build.gradle'),'plugins { id "com.android.application" }');
  await writeFile(join(root,'app/build/outputs/apk/debug/app-debug.apk'),'fixture, not a real APK');
  const lines:string[]=[];const controller=new ProjectBuildController({appendLine:(line:string)=>lines.push(line),show(){}} as any);
  const before=executions.length;
  selectedFolder=root;
  try {
    vscode.workspace.isTrusted=false;await controller.build();assert.equal(executions.length,before);assert.match(errors.at(-1)!,/Trust the workspace/);
    vscode.workspace.isTrusted=true;vscode.env.remoteName='ssh-remote';await controller.build();assert.match(errors.at(-1)!,/local desktop/);assert.equal(executions.length,before);
    vscode.env.remoteName=undefined;approval=undefined;await controller.build();assert.equal(executions.length,before);
    approval='Build APK';afterApproval=()=>controller.cancel();await controller.build();assert.equal(executions.length,before);
    afterApproval=()=>{vscode.workspace.isTrusted=false;};await controller.build();assert.equal(executions.length,before);
    afterApproval=undefined;vscode.workspace.isTrusted=true;autoExit=0;await controller.build();
    assert.equal(executions.length,before+1);assert.ok(allRows(controller).some(row=>row.label==='Build succeeded'));assert.ok(allRows(controller).some(row=>row.label==='app-debug.apk'));
    autoExit=1;await controller.build();assert.ok(allRows(controller).some(row=>row.label==='Build failed'));assert.ok(!allRows(controller).some(row=>row.label==='app-debug.apk'));
    assert.ok(lines.some(line=>line.includes('Working folder: '+root)));
  } finally {controller.dispose();autoExit=null;approval=undefined;afterApproval=undefined;selectedFolder='';vscode.workspace.isTrusted=true;vscode.env.remoteName=undefined;await rm(root,{recursive:true,force:true});}
});

async function expoFixture(){
  const root=await mkdtemp(join(tmpdir(),'MobileFlow Expo app with spaces-'));
  const put=async(file:string,content:string)=>{await mkdir(join(root,file,'..'),{recursive:true});await writeFile(join(root,file),content);};
  await put('package.json','{"dependencies":{"expo":"fixture","react-native":"fixture"}}');await put('node_modules/react-native/package.json','{}');await put('node_modules/expo/package.json','{"bin":{"expo":"bin/cli"}}');await put('node_modules/expo/bin/cli','fixture');
  const controller=new ProjectBuildController({appendLine(){},show(){}} as any);selectedFolder=root;approval=undefined;autoExit=0;
  return {root,controller,generate:()=>{mkdirSync(join(root,'android/app'),{recursive:true});writeFileSync(join(root,'android/settings.gradle'),'rootProject.name="Fixture"');writeFileSync(join(root,'android/app/build.gradle'),'plugins { id "com.android.application" }');writeFileSync(join(root,'android/gradlew'),'#!/bin/sh\nexit 0');chmodSync(join(root,'android/gradlew'),0o755);writeFileSync(join(root,'android/gradlew.bat'),'@exit /b 0');},dispose:async()=>{controller.dispose();selectedFolder='';approval=undefined;approvals=[];beforeTaskExit=undefined;afterApproval=undefined;autoExit=null;vscode.workspace.isTrusted=true;await rm(root,{recursive:true,force:true});}};
}
test('Expo setup and APK build require separate approvals; declining build preserves generated native files',async()=>{
  const f=await expoFixture(),count=executions.length;try{
    await f.controller.select();assert.ok(allRows(f.controller).some(row=>row.label==='Android setup required'));
    await f.controller.build();assert.equal(executions.length,count);
    beforeTaskExit=task=>{if((task.execution as Execution).args instanceof Array&&((task.execution as Execution).args as string[]).includes('prebuild'))f.generate();};
    approvals=['Generate Android project',undefined];await f.controller.build();assert.equal(executions.length,count+1);assert.equal(executions.at(-1).task.name,'Expo: prepare Android project');
    assert.ok(allRows(f.controller).some(row=>row.label==='Android project ready'));
    approval='Build APK';await f.controller.build();assert.equal(executions.length,count+2);
    const buildArgs = executions.at(-1).task.execution.args as (string | {value: string})[];
    assert.deepEqual(buildArgs.map(arg => typeof arg === 'string' ? arg : arg.value), ['assembleDebug','--console=plain','--no-daemon']);
  }finally{await f.dispose();}
});
test('Expo generation cancellation, trust loss and a newly created native directory prevent task execution',async()=>{
  const f=await expoFixture(),count=executions.length;try{
    approval='Generate Android project';afterApproval=()=>f.controller.cancel();await f.controller.build();assert.equal(executions.length,count);
    afterApproval=()=>{vscode.workspace.isTrusted=false;};await f.controller.build();assert.equal(executions.length,count);vscode.workspace.isTrusted=true;
    afterApproval=()=>{mkdirSync(join(f.root,'android'));};await f.controller.build();assert.equal(executions.length,count);assert.match(errors.at(-1)!,/existing android\/ folder/);
  }finally{await f.dispose();}
});
test('failed Expo setup or incomplete generated output cannot continue to APK building',async()=>{
  const f=await expoFixture(),count=executions.length;try{
    approval='Generate Android project';autoExit=7;await f.controller.build();assert.equal(executions.length,count+1);assert.match(errors.at(-1)!,/Expo Android setup failed/);
    autoExit=0;await f.controller.build();assert.equal(executions.length,count+2);assert.match(errors.at(-1)!,/without producing a complete Android/);
    assert.ok(!allRows(f.controller).some(row=>row.label==='Build succeeded'));
  }finally{await f.dispose();}
});

test('selecting another project or output folder for installation does not require build markers',async()=>{
  const root=await mkdtemp(join(tmpdir(),'MobileFlow prebuilt APK output '));await writeFile(join(root,'another-app.apk'),'synthetic prebuilt APK');
  const controller=new ProjectBuildController({appendLine(){},show(){}} as any);const before=errors.length,count=executions.length;selectedFolder=root;
  try{
    await controller.select();const rows=allRows(controller);assert.equal(errors.length,before);assert.equal(executions.length,count);
    assert.ok(rows.some(row=>row.label==='Ready to find and install existing APKs'));
    assert.ok(!rows.some(row=>row.command?.command==='mobileflow.buildProject'));
    assert.ok(rows.some(row=>row.label==='Building requires an app project root'));
    const install=rows.find(row=>row.label==='Install APK from this folder…')!;
    assert.equal(install.command?.command,'mobileflow.installApkFromFolder');assert.deepEqual(install.command?.arguments,[{scheme:'file',fsPath:root}]);
    const another=rows.find(row=>row.label==='Install APK from another folder…')!;assert.equal(another.command?.command,'mobileflow.installApkFromFolder');assert.deepEqual(another.command?.arguments,[]);
    // Choosing a folder with an unrelated/malformed manifest must not block prebuilt installation either.
    await writeFile(join(root,'package.json'),'{');await controller.select();assert.equal(errors.length,before);assert.ok(allRows(controller).some(row=>row.label==='Install APK from this folder…'));
  }finally{controller.dispose();selectedFolder='';await rm(root,{recursive:true,force:true});}
});

test('project view adds several folders, deduplicates them, persists them and removes only list entries',async()=>{
  const root=await mkdtemp(join(tmpdir(),'MobileFlow multiple projects ')),a=join(root,'first','app'),b=join(root,'second','app'),c=join(root,'later');
  for(const folder of [a,b,c]){await mkdir(folder,{recursive:true});await writeFile(join(folder,'existing.apk'),'preserve APK bytes');}
  let saved:string[]=[];const store={get:()=>saved,set:async(folders:string[])=>{saved=[...folders];}};
  const output={appendLine(){},show(){}};const controller=new ProjectBuildController(output as any,store);let restored:InstanceType<typeof ProjectBuildController>|undefined;
  try{
    selectedFolders=[a,b,a];await controller.select();assert.equal(lastOpenOptions.canSelectMany,true);let parents=controller.getChildren(undefined);assert.equal(parents.length,2);assert.deepEqual(saved,[a,b]);
    assert.notEqual(controller.getTreeItem(parents[0]).id,controller.getTreeItem(parents[1]).id);
    for(const parent of parents){const install=controller.getChildren(parent).find(row=>row.label==='Install APK from this folder…')!;assert.deepEqual(install.command?.arguments,[{scheme:'file',fsPath:parent.folder}]);}
    selectedFolders=[c];await controller.select();assert.equal(controller.getChildren(undefined).length,3);assert.deepEqual(saved,[a,b,c]);
    restored=new ProjectBuildController(output as any,store);await restored.restore();assert.equal(restored.getChildren(undefined).length,3);
    const first=restored.getChildren(undefined).find(row=>row.folder===a)!;await restored.remove(first);assert.deepEqual(saved,[b,c]);assert.equal(await readFile(join(a,'existing.apk'),'utf8'),'preserve APK bytes');
  }finally{controller.dispose();restored?.dispose();selectedFolders=undefined;await rm(root,{recursive:true,force:true});}
});
test('missing saved project folders stay visible and are never built or silently removed',async()=>{
  const root=await mkdtemp(join(tmpdir(),'MobileFlow unavailable project ')),missing=join(root,'moved-app');let saved=[missing];
  const controller=new ProjectBuildController({appendLine(){},show(){}} as any,{get:()=>saved,set:async(value:string[])=>{saved=value;}});
  try{await controller.restore();const parents=controller.getChildren(undefined);assert.equal(parents.length,1);assert.match(parents[0].description!,/Folder unavailable/);const children=controller.getChildren(parents[0]);assert.ok(!children.some(row=>row.command?.command==='mobileflow.buildProject'));assert.ok(!children.some(row=>row.label==='Install APK from this folder…'));assert.deepEqual(saved,[missing]);}
  finally{controller.dispose();await rm(root,{recursive:true,force:true});}
});
test('build actions target the clicked project and retain outputs separately for several apps',async()=>{
  const root=await mkdtemp(join(tmpdir(),'MobileFlow scoped builds ')),folders=[join(root,'app A'),join(root,'app B')];
  for(const folder of folders){await mkdir(join(folder,'app/build/outputs/apk/debug'),{recursive:true});await writeFile(join(folder,'settings.gradle'),'');await writeFile(join(folder,'app/build.gradle'),'plugins { id "com.android.application" }');await writeFile(join(folder,'gradlew'),'#!/bin/sh\nexit 0');await chmod(join(folder,'gradlew'),0o755);await writeFile(join(folder,'gradlew.bat'),'@exit /b 0');await writeFile(join(folder,'app/build/outputs/apk/debug/app-debug.apk'),'synthetic APK');}
  const controller=new ProjectBuildController({appendLine(){},show(){}} as any);const before=executions.length;
  try{
    selectedFolders=folders;await controller.select();approval='Build APK';autoExit=0;selectedFolder=folders[1];afterApproval=()=>{selectedFolder=folders[0];};
    await controller.build(vscode.Uri.file(folders[1]) as any);assert.equal(executions.length,before+1);assert.equal(executions.at(-1).task.execution.options.cwd,folders[1]);
    let parents=controller.getChildren(undefined);assert.ok(!controller.getChildren(parents[0]).some(row=>row.label==='app-debug.apk'));assert.ok(controller.getChildren(parents[1]).some(row=>row.label==='app-debug.apk'));
    afterApproval=undefined;selectedFolder=folders[0];await controller.build(vscode.Uri.file(folders[0]) as any);parents=controller.getChildren(undefined);assert.ok(parents.every(parent=>controller.getChildren(parent).some(row=>row.label==='app-debug.apk')));
    const count=executions.length;projectPicker=()=>undefined;await controller.build();assert.equal(executions.length,count);
    projectPicker=items=>items.find(item=>item.description===folders[1]);selectedFolder=folders[1];await controller.build();assert.equal(executions.at(-1).task.execution.options.cwd,folders[1]);
  }finally{controller.dispose();selectedFolders=undefined;selectedFolder='';approval=undefined;autoExit=null;afterApproval=undefined;projectPicker=undefined;await rm(root,{recursive:true,force:true});}
});

test('build controller passes the configured SDK to the selected task without setting global environment',async()=>{
  const root=await mkdtemp(join(tmpdir(),'MobileFlow SDK handoff '));await mkdir(join(root,'app'),{recursive:true});
  await writeFile(join(root,'settings.gradle'),'');await writeFile(join(root,'app/build.gradle'),'plugins { id "com.android.application" }');await writeFile(join(root,'gradlew'),'#!/bin/sh\nexit 0');await chmod(join(root,'gradlew'),0o755);await writeFile(join(root,'gradlew.bat'),'@exit /b 0');await mkdir(join(root,'Android SDK'));
  const controller=new ProjectBuildController({appendLine(){},show(){}} as any),priorHome=process.env.ANDROID_HOME,priorRoot=process.env.ANDROID_SDK_ROOT;
  try{selectedFolder=root;approval='Build APK';autoExit=0;configuredSdk=join(root,'Android SDK');await controller.build();assert.deepEqual(executions.at(-1).task.execution.options.env,{ANDROID_HOME:configuredSdk,ANDROID_SDK_ROOT:configuredSdk});assert.equal(process.env.ANDROID_HOME,priorHome);assert.equal(process.env.ANDROID_SDK_ROOT,priorRoot);}
  finally{controller.dispose();configuredSdk=undefined;selectedFolder='';approval=undefined;autoExit=null;await rm(root,{recursive:true,force:true});}
});
test('release setup row, details command and release confirmation report signing without secrets', async () => {
  const root = await mkdtemp(join(tmpdir(),'MobileFlow release app-'));
  await mkdir(join(root,'app'),{recursive:true});
  await writeFile(join(root,'settings.gradle'),'');await writeFile(join(root,'gradlew'),'#!/bin/sh\nexit 0');await chmod(join(root,'gradlew'),0o755);await writeFile(join(root,'gradlew.bat'),'@exit /b 0');
  await writeFile(join(root,'app/build.gradle'),'plugins { id "com.android.application" }\nandroid { defaultConfig { versionCode 9; versionName "1.4" }\n signingConfigs { release { storePassword "s3cret-value" } }\n buildTypes { release { signingConfig signingConfigs.debug } } }');
  const lines:string[]=[];const controller=new ProjectBuildController({appendLine:(line:string)=>lines.push(line),show(){}} as any);
  selectedFolder=root;selectedFolders=undefined;projectPicker=undefined;approvals=[];afterApproval=undefined;vscode.workspace.isTrusted=true;vscode.env.remoteName=undefined;
  try {
    await controller.select();
    const row=allRows(controller).find(candidate=>candidate.label.startsWith('Release '))!;
    assert.equal(row.label,'Release 1.4 (9) · debug key · 1 issue');assert.equal(row.icon,'warning');assert.equal(row.command?.command,'mobileflow.showReleaseSetup');
    await controller.showReleaseSetup(row.command!.arguments![0] as any);
    const report=lines.join('\n');assert.match(report,/Release signing: debug key/);assert.match(report,/Nothing was changed/);assert.ok(!report.includes('s3cret-value'));
    const before=executions.length;approval=undefined;await controller.build(undefined,'release-apk');assert.equal(executions.length,before);
    assert.match(lastWarningDetail,/Release signing: debug key/);assert.match(lastWarningDetail,/Google Play rejects/);assert.ok(!lastWarningDetail.includes('s3cret-value'));
  } finally { controller.dispose(); await rm(root,{recursive:true,force:true}); }
});
test('release builds check output signatures, and missing tools skip the check without failing the build', async () => {
  const root = await mkdtemp(join(tmpdir(),'MobileFlow signed release-'));
  await mkdir(join(root,'app/build/outputs/apk/release'),{recursive:true});
  await writeFile(join(root,'settings.gradle'),'');await writeFile(join(root,'gradlew'),'#!/bin/sh\nexit 0');await chmod(join(root,'gradlew'),0o755);await writeFile(join(root,'gradlew.bat'),'@exit /b 0');
  await writeFile(join(root,'app/build.gradle'),'plugins { id "com.android.application" }');
  const apk=join(root,'app/build/outputs/apk/release/app-release.apk');await writeFile(apk,'fixture, not a real APK');
  const debugSigned='Verifies\nVerified using v2 scheme (APK Signature Scheme v2): true\nV3.0 Signer: certificate DN: CN=Android Debug, O=Android, C=US\nV3.0 Signer: certificate SHA-256 digest: 1c0087e3938d01fae2ef4647822feae414da64720a2642b6c2424de65fb7a054\n';
  const calls:string[][]=[];const processes={run:async(_file:string,args:readonly string[])=>{calls.push([...args]);return {stdout:Buffer.from(debugSigned),stderr:Buffer.alloc(0)};}};
  let toolsAvailable=true;
  const findTools=async()=>{if(!toolsAvailable)throw new Error('Signature checks need a Java runtime with keytool.');return {java:'/jdk/bin/java',keytool:'/jdk/bin/keytool',apksignerJar:'/sdk/lib/apksigner.jar'};};
  const lines:string[]=[];const controller=new ProjectBuildController({appendLine:(line:string)=>lines.push(line),show(){}} as any,undefined,{processes,findTools});
  selectedFolder=root;selectedFolders=undefined;projectPicker=undefined;approvals=[];afterApproval=undefined;vscode.workspace.isTrusted=true;vscode.env.remoteName=undefined;
  try {
    await controller.select();approval='Build APK';autoExit=0;const noticeCount=notices.length;
    await controller.build(undefined,'release-apk');
    assert.deepEqual(calls,[['-jar','/sdk/lib/apksigner.jar','verify','--print-certs','--verbose',apk]]);
    const row=allRows(controller).find(candidate=>candidate.label==='app-release.apk')!;
    assert.equal(row.description,'debug key');assert.equal(row.icon,'warning');
    assert.match(lines.join('\n'),/SHA-256: 1C:00:87/);assert.match(notices.slice(noticeCount).join('\n'),/Warning: debug key\. Google Play will not accept it/);
    toolsAvailable=false;await controller.build(undefined,'release-apk');
    assert.equal(calls.length,1);assert.match(lines.join('\n'),/Signature check skipped: Signature checks need a Java runtime/);
    assert.ok(allRows(controller).some(candidate=>candidate.label==='Build succeeded'));
    assert.match(notices.at(-1)!,/signature could not be checked/);
  } finally { autoExit=null;approval=undefined;controller.dispose(); await rm(root,{recursive:true,force:true}); }
});
test('release history blocks versionCode reuse and Bump version updates only the version lines', async () => {
  const root = await mkdtemp(join(tmpdir(),'MobileFlow version history-'));
  await mkdir(join(root,'app/build/outputs/apk/release'),{recursive:true});
  await writeFile(join(root,'settings.gradle'),'');await writeFile(join(root,'gradlew'),'#!/bin/sh\nexit 0');await chmod(join(root,'gradlew'),0o755);await writeFile(join(root,'gradlew.bat'),'@exit /b 0');
  const script='plugins { id "com.android.application" }\nandroid {\n  defaultConfig {\n    versionCode 9\n    versionName "1.4"\n  }\n}\n';
  await writeFile(join(root,'app/build.gradle'),script);await writeFile(join(root,'app/build/outputs/apk/release/app-release.apk'),'fixture');
  let saved:unknown;const history={get:()=>saved,set:async(value:unknown)=>{saved=value;}};
  const findTools=async()=>{throw new Error('no tools in this test');};
  const controller=new ProjectBuildController({appendLine(){},show(){}} as any,undefined,{processes:{run:async()=>({stdout:Buffer.alloc(0),stderr:Buffer.alloc(0)})},findTools,history});
  selectedFolder=root;selectedFolders=undefined;approvals=[];afterApproval=undefined;vscode.workspace.isTrusted=true;vscode.env.remoteName=undefined;
  try {
    await controller.select();approval='Build APK';autoExit=0;
    await controller.build(undefined,'release-apk');
    const record=Object.values(saved as Record<string,any>)[0];assert.equal(record.versionCode,9);assert.equal(record.versionName,'1.4');
    assert.ok(!/is not higher than/.test(lastWarningDetail));
    await controller.build(undefined,'release-apk');assert.match(lastWarningDetail,/versionCode 9 is not higher than 9, which a release build already used/);

    projectPicker=items=>{assert.deepEqual(items.map(item=>`${item.label} ${item.description}`),['Build number only 1.4 (10)','Patch 1.4.1 (10)','Minor 1.5.0 (10)','Major 2.0.0 (10)']);return items.find(item=>item.bump==='patch');};
    approval=undefined;await controller.bumpVersion();assert.equal(await readFile(join(root,'app/build.gradle'),'utf8'),script);
    approval='Update version';await controller.bumpVersion();
    assert.equal(await readFile(join(root,'app/build.gradle'),'utf8'),script.replace('versionCode 9','versionCode 10').replace('"1.4"','"1.4.1"'));
    assert.match(lastWarningDetail,/From: 1\.4 \(9\)\nTo: 1\.4\.1 \(10\)/);assert.match(lastWarningDetail,/Highest versionCode built for release here: 9/);
    assert.ok(allRows(controller).some(candidate=>candidate.label.startsWith('Release 1.4.1 (10)')));
    approval='Build APK';await controller.build(undefined,'release-apk');assert.ok(!/is not higher than/.test(lastWarningDetail));
    assert.equal(Object.values(saved as Record<string,any>)[0].versionCode,10);
  } finally { projectPicker=undefined;autoExit=null;approval=undefined;controller.dispose(); await rm(root,{recursive:true,force:true}); }
});
test('a saved upload key is injected only through the task environment and checked after the build', async () => {
  const root = await mkdtemp(join(tmpdir(),'MobileFlow upload key-'));
  await mkdir(join(root,'app/build/outputs/apk/release'),{recursive:true});
  await writeFile(join(root,'settings.gradle'),'');await writeFile(join(root,'gradlew'),'#!/bin/sh\nexit 0');await chmod(join(root,'gradlew'),0o755);await writeFile(join(root,'gradlew.bat'),'@exit /b 0');
  await writeFile(join(root,'app/build.gradle'),'plugins { id "com.android.application" }\nandroid { defaultConfig { versionCode 1; versionName "1.0" }\n buildTypes { release { signingConfig signingConfigs.debug } } }');
  await writeFile(join(root,'app/build/outputs/apk/release/app-release.apk'),'fixture');
  const keystore=join(root,'..',`${root.split(/[\\/]/).pop()}-upload.jks`);await writeFile(keystore,'keystore fixture');
  const secret='Upload-Secret-Passw0rd';const expected='ED:E5:B4:99:5D:D8:A0:58:BD:43:0C:15:2F:5F:CD:F2:3A:CB:B6:C5:DA:A6:16:A7:E9:76:11:62:80:70:7D:52';
  const values=new Map<string,string>();const secrets={get:async(key:string)=>values.get(key),store:async(key:string,value:string)=>{values.set(key,value);},delete:async(key:string)=>{values.delete(key);}};
  const projectKey=process.platform==='win32'?root.toLowerCase():root;
  values.set(`mobileflow.signing.v1:${projectKey}`,JSON.stringify({storeFile:keystore,alias:'upload',storePassword:secret,keyPassword:secret,subject:'CN=Kenn Builds',sha256:expected}));
  let signedWith=expected;
  const processes={run:async()=>({stdout:Buffer.from(`Verifies\nV3.0 Signer: certificate DN: CN=Kenn Builds\nV3.0 Signer: certificate SHA-256 digest: ${signedWith.replace(/:/g,'').toLowerCase()}\n`),stderr:Buffer.alloc(0)})};
  const findTools=async()=>({java:'/jdk/bin/java',keytool:'/jdk/bin/keytool',apksignerJar:'/sdk/lib/apksigner.jar'});
  const lines:string[]=[];const controller=new ProjectBuildController({appendLine:(line:string)=>lines.push(line),show(){}} as any,undefined,{processes,findTools,secrets});
  selectedFolder=root;selectedFolders=undefined;approvals=[];afterApproval=undefined;vscode.workspace.isTrusted=true;vscode.env.remoteName=undefined;
  try {
    await controller.select();
    assert.ok(allRows(controller).some(row=>row.label==='Upload key: upload · SHA-256 ED:E5:B4:99…'&&row.command?.command==='mobileflow.setUpSigning'));
    approval='Build APK';autoExit=0;await controller.build(undefined,'release-apk');
    const execution=executions.at(-1).task.execution;
    assert.equal(execution.options.env['ORG_GRADLE_PROJECT_android.injected.signing.store.password'],secret);
    assert.equal(execution.options.env['ORG_GRADLE_PROJECT_android.injected.signing.store.file'],keystore);
    assert.ok(!JSON.stringify(execution.args).includes(secret)&&!JSON.stringify(execution.command).includes(secret));
    assert.match(lastWarningDetail,/Upload key from MobileFlow: "upload"/);assert.match(lastWarningDetail,/overrides the project’s signingConfig for this build only/);
    assert.ok(!lastWarningDetail.includes(secret));assert.ok(!lines.join('\n').includes(secret));
    assert.equal(allRows(controller).find(row=>row.label==='app-release.apk')!.description,'release key');

    signedWith='1C:00:87:E3:93:8D:01:FA:E2:EF:46:47:82:2F:EA:E4:14:DA:64:72:0A:26:42:B6:C2:42:4D:E6:5F:B7:A0:54';
    await controller.build(undefined,'release-apk');
    assert.equal(allRows(controller).find(row=>row.label==='app-release.apk')!.description,'signature does not verify');
    assert.match(lines.join('\n'),/Not signed with the configured upload key/);

    await rm(keystore);const before=executions.length;
    await controller.build(undefined,'release-apk');assert.equal(executions.length,before);assert.match(errors.at(-1)!,/upload keystore for this project was not found/);
  } finally { autoExit=null;approval=undefined;controller.dispose(); await rm(root,{recursive:true,force:true}); await rm(keystore,{force:true}); }
});
test('Publish to Google Play makes no request before the final confirmation and never logs credentials', async () => {
  const root = await mkdtemp(join(tmpdir(),'MobileFlow play flow-'));
  await mkdir(join(root,'app/build/outputs/bundle/release'),{recursive:true});
  await writeFile(join(root,'settings.gradle'),'');await writeFile(join(root,'gradlew'),'#!/bin/sh\nexit 0');await chmod(join(root,'gradlew'),0o755);await writeFile(join(root,'gradlew.bat'),'@exit /b 0');
  await writeFile(join(root,'app/build.gradle'),'plugins { id "com.android.application" }\nandroid { defaultConfig { applicationId "xyz.kennbuilds.app"; versionCode 46; versionName "1.2.0" } }');
  const aab=join(root,'app/build/outputs/bundle/release/app-release.aab');await writeFile(aab,'AAB-BYTES');
  const { privateKey } = generateKeyPairSync('rsa',{modulusLength:2048,privateKeyEncoding:{type:'pkcs8',format:'pem'},publicKeyEncoding:{type:'spki',format:'pem'}});
  const values=new Map<string,string>([['mobileflow.play.serviceAccount.v1',JSON.stringify({type:'service_account',client_email:'publisher@demo.iam.gserviceaccount.com',private_key:privateKey,token_uri:'https://oauth2.googleapis.com/token'})]]);
  const secrets={get:async(key:string)=>values.get(key),store:async(key:string,value:string)=>{values.set(key,value);},delete:async(key:string)=>{values.delete(key);}};
  const keytoolOutput='Signer #1:\n\nCertificate #1:\nOwner: CN=Kenn Builds\nCertificate fingerprints:\n\t SHA256: ED:E5:B4:99\n';
  const processes={run:async()=>({stdout:Buffer.from(keytoolOutput),stderr:Buffer.alloc(0)})};
  const findTools=async()=>({java:'/jdk/bin/java',keytool:'/jdk/bin/keytool',apksignerJar:'/sdk/lib/apksigner.jar'});
  const requests:string[]=[];const api='https://androidpublisher.googleapis.com';
  const google=(async(url:string,init:any={})=>{
    requests.push(`${init.method ?? 'GET'} ${url}`);const json=(value:unknown)=>new Response(JSON.stringify(value),{status:200});
    if(url==='https://oauth2.googleapis.com/token')return json({access_token:'ya29.secret-token'});
    if(url.endsWith('/edits'))return json({id:'e1'});
    if(url.endsWith('/edits/e1/tracks'))return json({tracks:[{track:'internal',releases:[{versionCodes:['45']}]}]});
    if(url.includes('/bundles?uploadType=media'))return json({versionCode:46});
    return json({});
  }) as unknown as typeof fetch;
  const lines:string[]=[];const controller=new ProjectBuildController({appendLine:(line:string)=>lines.push(line),show(){}} as any,undefined,{processes,findTools,secrets,fetch:google});
  selectedFolder=root;selectedFolders=undefined;approvals=[];afterApproval=undefined;vscode.workspace.isTrusted=true;vscode.env.remoteName=undefined;
  projectPicker=items=>items.find(item=>item.value==='internal') ?? items[0];
  try {
    await controller.select();
    assert.ok(allRows(controller).some(row=>row.label==='Publish to Google Play…'&&row.command?.command==='mobileflow.publishToPlay'));
    inputs=['xyz.kennbuilds.app','Bug fixes'];approval=undefined;await controller.publishToPlay();
    assert.equal(requests.length,0);assert.match(lastWarningDetail,/App: xyz\.kennbuilds\.app\nTrack: internal\nRelease: available to testers\nversionCode: 46/);
    assert.match(lastWarningDetail,/Signature: SHA-256 ED:E5:B4:99/);assert.match(lastWarningDetail,/Service account: publisher@demo\.iam\.gserviceaccount\.com/);

    inputs=['xyz.kennbuilds.app','Bug fixes'];approval='Publish to Google Play';await controller.publishToPlay();
    assert.deepEqual((requests as string[]).map(request=>request.replace(api,'')),['POST https://oauth2.googleapis.com/token','POST /androidpublisher/v3/applications/xyz.kennbuilds.app/edits',
      'GET /androidpublisher/v3/applications/xyz.kennbuilds.app/edits/e1/tracks','POST /upload/androidpublisher/v3/applications/xyz.kennbuilds.app/edits/e1/bundles?uploadType=media',
      'PUT /androidpublisher/v3/applications/xyz.kennbuilds.app/edits/e1/tracks/internal','POST /androidpublisher/v3/applications/xyz.kennbuilds.app/edits/e1:commit']);
    assert.ok(allRows(controller).some(row=>row.label==='Published 46 to Play internal'));
    const log=lines.join('\n');assert.ok(!log.includes('PRIVATE KEY')&&!log.includes('ya29.secret-token'));assert.match(log,/Published versionCode 46 to internal/);
  } finally { projectPicker=undefined;inputs=[];approval=undefined;controller.dispose(); await rm(root,{recursive:true,force:true}); }
});
test('Manage Google Play rollout only reads until the change is confirmed, then halts the chosen release', async () => {
  const root = await mkdtemp(join(tmpdir(),'MobileFlow play rollout-'));
  await mkdir(join(root,'app'),{recursive:true});
  await writeFile(join(root,'settings.gradle'),'');await writeFile(join(root,'gradlew'),'#!/bin/sh\nexit 0');await chmod(join(root,'gradlew'),0o755);await writeFile(join(root,'gradlew.bat'),'@exit /b 0');
  await writeFile(join(root,'app/build.gradle'),'plugins { id "com.android.application" }\nandroid { defaultConfig { applicationId "xyz.kennbuilds.app"; versionCode 46 } }');
  const { privateKey } = generateKeyPairSync('rsa',{modulusLength:2048,privateKeyEncoding:{type:'pkcs8',format:'pem'},publicKeyEncoding:{type:'spki',format:'pem'}});
  const values=new Map<string,string>([['mobileflow.play.serviceAccount.v1',JSON.stringify({type:'service_account',client_email:'publisher@demo.iam.gserviceaccount.com',private_key:privateKey})]]);
  const secrets={get:async(key:string)=>values.get(key),store:async(key:string,value:string)=>{values.set(key,value);},delete:async(key:string)=>{values.delete(key);}};
  const productionTrack={track:'production',releases:[{versionCodes:['45'],status:'completed'},{versionCodes:['46'],status:'inProgress',userFraction:0.1}]};
  const requests:string[]=[];const app='https://androidpublisher.googleapis.com/androidpublisher/v3/applications/xyz.kennbuilds.app';
  const google=(async(url:string,init:any={})=>{
    const method=init.method ?? 'GET';requests.push(`${method} ${url.replace(app,'')}`);const json=(value:unknown)=>new Response(JSON.stringify(value),{status:200});
    if(url.startsWith('https://oauth2.googleapis.com/'))return json({access_token:'ya29.rollout-token'});
    if(url.endsWith('/edits'))return json({id:'e1'});
    if(url.endsWith('/edits/e1/tracks'))return json({tracks:[productionTrack,{track:'beta',releases:[{versionCodes:['47'],status:'halted',userFraction:0.2}]}]});
    if(url.endsWith('/edits/e1/tracks/production')&&method==='GET')return json(productionTrack);
    return method==='DELETE'?new Response('',{status:204}):json({});
  }) as unknown as typeof fetch;
  const lines:string[]=[];const controller=new ProjectBuildController({appendLine:(line:string)=>lines.push(line),show(){}} as any,undefined,{secrets,fetch:google});
  selectedFolder=root;selectedFolders=undefined;approvals=[];afterApproval=undefined;vscode.workspace.isTrusted=true;vscode.env.remoteName=undefined;
  let offered:string[]=[];
  projectPicker=items=>{const release=items.find(item=>item.label?.startsWith('production'));if(release)return release;offered=items.map(item=>item.label);return items.find(item=>item.label==='Halt rollout');};
  try {
    await controller.select();
    assert.ok(allRows(controller).some(row=>row.label==='Manage Google Play rollout…'&&row.command?.command==='mobileflow.managePlayRollout'));
    inputs=['xyz.kennbuilds.app'];approval=undefined;await controller.managePlayRollout();
    assert.deepEqual(offered,['Increase to 20%','Increase to 50%','Halt rollout','Complete rollout (100%)']);
    assert.match(lastWarningDetail,/versionCode: 46\nNow: rolling out at 10%\nAfter: halted at 10%/);
    assert.deepEqual(requests,['POST https://oauth2.googleapis.com/token','POST /edits','GET /edits/e1/tracks','DELETE /edits/e1']);

    requests.length=0;inputs=['xyz.kennbuilds.app'];approval='Apply change';await controller.managePlayRollout();
    assert.deepEqual(requests.filter(request=>!request.includes('oauth2')),['POST /edits','GET /edits/e1/tracks','DELETE /edits/e1','POST /edits','GET /edits/e1/tracks/production','PUT /edits/e1/tracks/production','POST /edits/e1:commit']);
    assert.ok(allRows(controller).some(row=>row.label==='Google Play rollout updated'));
    assert.match(lines.join('\n'),/xyz\.kennbuilds\.app production versionCode 46: halted at 10%/);assert.ok(!lines.join('\n').includes('ya29.rollout-token'));
  } finally { projectPicker=undefined;inputs=[];approval=undefined;controller.dispose(); await rm(root,{recursive:true,force:true}); }
});
test('iOS archive builds list schemes, confirm every command, then archive and export an IPA on macOS only', async () => {
  const root = await mkdtemp(join(tmpdir(),'MobileFlow ios app-'));
  await mkdir(join(root,'Demo.xcworkspace'),{recursive:true});
  const listed:string[][]=[];
  const processes={run:async(_file:string,args:readonly string[])=>{listed.push([...args]);return {stdout:Buffer.from('{"workspace":{"schemes":["Demo","DemoWidget"]}}'),stderr:Buffer.alloc(0)};}};
  const lines:string[]=[];const controller=new ProjectBuildController({appendLine:(line:string)=>lines.push(line),show(){}} as any,undefined,{processes,platform:'darwin'});
  const other=new ProjectBuildController({appendLine(){},show(){}} as any,undefined,{processes,platform:'win32'});
  selectedFolder=root;selectedFolders=undefined;approvals=[];afterApproval=undefined;vscode.workspace.isTrusted=true;vscode.env.remoteName=undefined;
  const picks:string[][]=[];
  projectPicker=items=>{picks.push(items.map(item=>item.label));return items.find(item=>item.label==='Demo'||item.label==='Ad hoc')??items[0];};
  const before=executions.length;const derived=join(root,'build','mobileflow-ios');
  try {
    await controller.select();
    assert.ok(allRows(controller).some(row=>row.label==='Build iOS · Archive and IPA\u2026'&&row.command?.command==='mobileflow.buildIosArchive'));
    assert.ok(allRows(controller).some(row=>row.description==='Xcode · Ready to build or install'));
    assert.ok(!allRows(controller).some(row=>row.label==='Building requires an app project root'));
    approval=undefined;await controller.buildIos(undefined,'ios-archive');
    assert.equal(executions.length,before,'nothing runs until the build is confirmed');
    assert.deepEqual(listed,[['-list','-json','-workspace',join(root,'Demo.xcworkspace')]]);
    assert.deepEqual(picks,[['Demo','DemoWidget'],['Release','Debug'],['Development','Ad hoc','App Store'],["Use the project's signing settings",'Manual: choose a certificate and profile on this Mac']]);
    assert.match(lastWarningDetail,/Scheme: Demo \(Release\)\nExport: ad-hoc\nCommands:\n\/usr\/bin\/xcodebuild -workspace .* archive\n\/usr\/bin\/xcodebuild -exportArchive /);
    assert.match(lastWarningDetail,/does not create or change certificates or profiles, and nothing is uploaded/);

    approval='Build iOS';autoExit=0;
    beforeTaskExit=task=>{if(task.execution&&(task.execution as any).args[0]==='-exportArchive'){mkdirSync(join(derived,'Export','ad-hoc'),{recursive:true});writeFileSync(join(derived,'Export','ad-hoc','Demo.ipa'),'IPA');}};
    await controller.buildIos(undefined,'ios-archive');
    const ran=executions.slice(before).map(execution=>execution.task.execution);
    assert.deepEqual(ran.map(execution=>[execution.command,execution.args.at(-1)==='archive'?'archive':execution.args[0],execution.options.cwd]),[['/usr/bin/xcodebuild','archive',root],['/usr/bin/xcodebuild','-exportArchive',root]]);
    assert.equal(await readFile(join(derived,'ExportOptions-ad-hoc.plist'),'utf8').then(text=>/<string>ad-hoc<\/string>/.test(text)),true);
    assert.ok(allRows(controller).some(row=>row.label==='iOS build succeeded'));assert.ok(allRows(controller).some(row=>row.label==='Demo.ipa'));
    assert.match(lines.join('\n'),/iOS outputs:\n.*Demo\.ipa/);

    await other.select();
    assert.ok(allRows(other).some(row=>row.label==='iOS builds need macOS with Xcode'));
    assert.ok(!allRows(other).some(row=>row.command?.command==='mobileflow.buildIosSimulator'));
    const count=executions.length;await other.buildIos(undefined,'ios-simulator');assert.equal(executions.length,count);assert.match(errors.at(-1)!,/need macOS with Xcode/);
  } finally { projectPicker=undefined;beforeTaskExit=undefined;autoExit=null;approval=undefined;controller.dispose();other.dispose(); await rm(root,{recursive:true,force:true}); }
});
test('Check iOS signing reads App Store Connect with the stored key, reports problems and never logs key material', async () => {
  const root = await mkdtemp(join(tmpdir(),'MobileFlow ios signing-'));
  await mkdir(join(root,'Demo.xcodeproj'),{recursive:true});await writeFile(join(root,'Demo.xcodeproj','project.pbxproj'),'PRODUCT_BUNDLE_IDENTIFIER = xyz.kennbuilds.app;');
  const { privateKey } = generateKeyPairSync('ec',{namedCurve:'prime256v1',privateKeyEncoding:{type:'pkcs8',format:'pem'},publicKeyEncoding:{type:'spki',format:'pem'}});
  const values=new Map<string,string>([['mobileflow.appStoreConnect.key.v1',JSON.stringify({issuerId:'57246542-96fe-1a63-e053-0824d011072a',keyId:'2X9R4HXF34',privateKey})]]);
  const secrets={get:async(key:string)=>values.get(key),store:async(key:string,value:string)=>{values.set(key,value);},delete:async(key:string)=>{values.delete(key);}};
  const requests:string[]=[];const auth:string[]=[];
  const apple=(async(url:string,init:any={})=>{
    requests.push(`${init.method ?? 'GET'} ${url.replace('https://api.appstoreconnect.apple.com/v1/','').split('?')[0]}`);auth.push(init.headers?.Authorization ?? '');
    const data=url.includes('/bundleIds')?[{id:'B1',type:'bundleIds',attributes:{identifier:'xyz.kennbuilds.app'}}]:[];
    return new Response(JSON.stringify({data}),{status:200});
  }) as unknown as typeof fetch;
  const lines:string[]=[];const controller=new ProjectBuildController({appendLine:(line:string)=>lines.push(line),show(){}} as any,undefined,{secrets,fetch:apple});
  selectedFolder=root;selectedFolders=undefined;vscode.workspace.isTrusted=true;vscode.env.remoteName=undefined;
  try {
    await controller.select();
    assert.ok(allRows(controller).some(row=>row.label==='Check iOS signing (App Store Connect)\u2026'&&row.command?.command==='mobileflow.checkIosSigning'));
    inputs=[undefined];await controller.checkIosSigning();
    assert.equal(requests.length,0,'cancelling the bundle ID prompt sends nothing');
    inputs=['xyz.kennbuilds.app'];await controller.checkIosSigning();
    assert.deepEqual(requests,['GET certificates','GET bundleIds','GET devices','GET profiles']);
    assert.ok(allRows(controller).some(row=>row.label==='iOS signing: 3 warning(s)'));
    const log=lines.join('\n');
    assert.match(log,/App bundle ID: xyz\.kennbuilds\.app\n  development: no usable profile/);
    assert.ok(!log.includes('PRIVATE KEY')&&!auth.some(token=>log.includes(token.slice(7))),'neither the key nor the token is logged');
  } finally { inputs=[];controller.dispose(); await rm(root,{recursive:true,force:true}); }
});
test('automatic iOS signing needs a separate account-change consent and the key file exists only during the build', async () => {
  const root = await mkdtemp(join(tmpdir(),'MobileFlow ios auto signing-'));
  await mkdir(join(root,'Demo.xcworkspace'),{recursive:true});
  const { privateKey } = generateKeyPairSync('ec',{namedCurve:'prime256v1',privateKeyEncoding:{type:'pkcs8',format:'pem'},publicKeyEncoding:{type:'spki',format:'pem'}});
  const values=new Map<string,string>([['mobileflow.appStoreConnect.key.v1',JSON.stringify({issuerId:'57246542-96fe-1a63-e053-0824d011072a',keyId:'2X9R4HXF34',privateKey})]]);
  const secrets={get:async(key:string)=>values.get(key),store:async(key:string,value:string)=>{values.set(key,value);},delete:async(key:string)=>{values.delete(key);}};
  const processes={run:async()=>({stdout:Buffer.from('{"workspace":{"schemes":["Demo"]}}'),stderr:Buffer.alloc(0)})};
  const lines:string[]=[];const controller=new ProjectBuildController({appendLine:(line:string)=>lines.push(line),show(){}} as any,undefined,{processes,secrets,platform:'darwin'});
  selectedFolder=root;selectedFolders=undefined;approvals=[];afterApproval=undefined;vscode.workspace.isTrusted=true;vscode.env.remoteName=undefined;
  projectPicker=items=>items.find(item=>item.label==='App Store'||item.label?.startsWith('Automatic signing'))??items[0];
  const before=executions.length;const seen:{path:string;contents:string}[]=[];
  try {
    await controller.select();
    approvals=[undefined];await controller.buildIos(undefined,'ios-archive');
    assert.equal(executions.length,before,'declining account changes stops before the build confirmation');
    assert.match(lastWarningDetail,/-allowProvisioningUpdates, Xcode may register .* create a signing certificate and add its private key to your login keychain/);

    approvals=['Allow account changes',undefined];await controller.buildIos(undefined,'ios-archive');
    assert.equal(executions.length,before);assert.match(lastWarningDetail,/-authenticationKeyPath <temporary key file>/);assert.match(lastWarningDetail,/You allowed Xcode to change your Apple Developer account/);

    approvals=['Allow account changes','Build iOS'];autoExit=0;
    beforeTaskExit=task=>{const args=(task.execution as any).args as string[];const path=args[args.indexOf('-authenticationKeyPath')+1];seen.push({path,contents:readFileSync(path,'utf8')});};
    await controller.buildIos(undefined,'ios-archive');
    assert.equal(executions.length,before+2);assert.equal(seen.length,2);
    assert.equal(seen[0].path,seen[1].path);assert.match(seen[0].path,/AuthKey_2X9R4HXF34\.p8$/);assert.equal(seen[0].contents.trim(),privateKey.trim());
    assert.ok(!existsSync(seen[0].path),'the temporary key file is deleted after the build');
    assert.ok(!lines.join('\n').includes(privateKey.trim().split('\n')[1]),'key material is never logged');

    autoExit=1;seen.length=0;approvals=['Allow account changes','Build iOS'];await controller.buildIos(undefined,'ios-archive');
    assert.equal(seen.length,1);assert.ok(!existsSync(seen[0].path),'the key file is deleted when the build fails too');
  } finally { projectPicker=undefined;beforeTaskExit=undefined;autoExit=null;approvals=[];approval=undefined;controller.dispose(); await rm(root,{recursive:true,force:true}); }
});
test('manual iOS signing offers only usable installed profiles, signs with the chosen one and refuses multi-target apps', async () => {
  const root = await mkdtemp(join(tmpdir(),'MobileFlow ios manual-'));
  await mkdir(join(root,'Demo.xcworkspace'),{recursive:true});await mkdir(join(root,'Demo.xcodeproj'),{recursive:true});
  await writeFile(join(root,'Demo.xcodeproj','project.pbxproj'),'PRODUCT_BUNDLE_IDENTIFIER = xyz.kennbuilds.app;\nPRODUCT_BUNDLE_IDENTIFIER = xyz.kennbuilds.appTests;');
  const profiles=join(root,'profiles');await mkdir(profiles);await writeFile(join(profiles,'store.mobileprovision'),'');
  const der=Buffer.from('distribution certificate');const sha1=createHash('sha1').update(der).digest('hex').toUpperCase();
  const decoded=`<plist version="1.0"><dict><key>Name</key><string>Demo Store</string><key>UUID</key><string>11111111-2222-3333-4444-555555555555</string><key>TeamIdentifier</key><array><string>ABCDE12345</string></array><key>ExpirationDate</key><date>2099-01-01T00:00:00Z</date><key>DeveloperCertificates</key><array><data>${der.toString('base64')}</data></array><key>Entitlements</key><dict><key>application-identifier</key><string>ABCDE12345.xyz.kennbuilds.app</string><key>get-task-allow</key><false/></dict></dict></plist>`;
  const securityCalls:string[]=[];
  const processes={run:async(file:string,args:readonly string[])=>{
    if(file==='/usr/bin/xcodebuild')return {stdout:Buffer.from('{"workspace":{"schemes":["Demo"]}}'),stderr:Buffer.alloc(0)};
    securityCalls.push(args[0]);
    return {stdout:Buffer.from(args[0]==='find-identity'?`  1) ${sha1} "Apple Distribution: Ken (ABCDE12345)"\n`:decoded),stderr:Buffer.alloc(0)};
  }};
  const controller=new ProjectBuildController({appendLine(){},show(){}} as any,undefined,{processes,platform:'darwin',profileFolders:[profiles]});
  selectedFolder=root;selectedFolders=undefined;approvals=[];afterApproval=undefined;vscode.workspace.isTrusted=true;vscode.env.remoteName=undefined;
  projectPicker=items=>items.find(item=>item.label==='App Store'||item.label?.startsWith('Manual'))??items[0];
  const before=executions.length;
  try {
    await controller.select();
    approval=undefined;await controller.buildIos(undefined,'ios-archive');
    assert.equal(executions.length,before);assert.deepEqual(securityCalls,['find-identity','cms'],'only read-only security commands run');
    assert.match(lastWarningDetail,/Signing: manual with "Apple Distribution: Ken \(ABCDE12345\)" and profile "Demo Store" \(11111111-2222-3333-4444-555555555555\) for xyz\.kennbuilds\.app, team ABCDE12345\. Read from this Mac; nothing in the keychain or your Apple Developer account changes/);
    assert.match(lastWarningDetail,/CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM=ABCDE12345 CODE_SIGN_IDENTITY=Apple Distribution: Ken \(ABCDE12345\) PROVISIONING_PROFILE_SPECIFIER=11111111-2222-3333-4444-555555555555 archive/);

    approval='Build iOS';autoExit=0;await controller.buildIos(undefined,'ios-archive');
    assert.equal(executions.length,before+2);
    assert.match(await readFile(join(root,'build','mobileflow-ios','ExportOptions-app-store.plist'),'utf8'),/<string>manual<\/string>[\s\S]*<key>xyz\.kennbuilds\.app<\/key>\n    <string>11111111-2222-3333-4444-555555555555<\/string>/);

    await writeFile(join(root,'Demo.xcodeproj','project.pbxproj'),'PRODUCT_BUNDLE_IDENTIFIER = xyz.kennbuilds.app;\nPRODUCT_BUNDLE_IDENTIFIER = xyz.kennbuilds.app.widget;');
    const count=executions.length;await controller.buildIos(undefined,'ios-archive');
    assert.equal(executions.length,count);assert.match(errors.at(-1)!,/2 bundle IDs \(xyz\.kennbuilds\.app, xyz\.kennbuilds\.app\.widget\).*applies one profile to every target/);
  } finally { projectPicker=undefined;autoExit=null;approval=undefined;controller.dispose(); await rm(root,{recursive:true,force:true}); }
});
test('registering an iOS device reads the account first and writes only after its own confirmation', async () => {
  const { privateKey } = generateKeyPairSync('ec',{namedCurve:'prime256v1',privateKeyEncoding:{type:'pkcs8',format:'pem'},publicKeyEncoding:{type:'spki',format:'pem'}});
  const values=new Map<string,string>([['mobileflow.appStoreConnect.key.v1',JSON.stringify({issuerId:'57246542-96fe-1a63-e053-0824d011072a',keyId:'2X9R4HXF34',privateKey})]]);
  const secrets={get:async(key:string)=>values.get(key),store:async(key:string,value:string)=>{values.set(key,value);},delete:async(key:string)=>{values.delete(key);}};
  let registered:any[]=[];const requests:string[]=[];
  const apple=(async(url:string,init:any={})=>{
    const method=init.method ?? 'GET';requests.push(`${method} ${url.replace('https://api.appstoreconnect.apple.com/v1/','').split('?')[0]}`);
    if(method==='GET')return new Response(JSON.stringify({data:registered}),{status:200});
    const body=JSON.parse(init.body);return new Response(JSON.stringify({data:{id:body.data.id ?? 'D1',type:'devices',attributes:{name:body.data.attributes.name ?? 'Test iPhone',udid:'ABCDEF01-0123456789ABCDEF',status:'ENABLED'}}}),{status:method==='POST'?201:200});
  }) as unknown as typeof fetch;
  const lines:string[]=[];const controller=new ProjectBuildController({appendLine:(line:string)=>lines.push(line),show(){}} as any,undefined,{secrets,fetch:apple});
  const connected=[{name:'Test iPhone',udid:'ABCDEF01-0123456789ABCDEF'}];
  let offered:string[]=[];projectPicker=items=>{offered=items.map(item=>item.label);return items[0];};
  selectedFolder='';approvals=[];afterApproval=undefined;
  try {
    inputs=[undefined];approval=undefined;await controller.registerIosDevice(connected);
    assert.deepEqual(offered,['Test iPhone','Enter a UDID\u2026']);assert.deepEqual(requests,['GET devices'],'cancelling the name prompt writes nothing');
    requests.length=0;inputs=['Test iPhone'];approval=undefined;await controller.registerIosDevice(connected);
    assert.deepEqual(requests,['GET devices']);assert.match(lastWarningDetail,/UDID: ABCDEF01-0123456789ABCDEF\nName: Test iPhone[\s\S]*100 devices of each type per membership year/);
    requests.length=0;inputs=['Test iPhone'];approval='Register device';await controller.registerIosDevice(connected);
    assert.deepEqual(requests,['GET devices','POST devices']);assert.match(lines.join('\n'),/registered iOS device "Test iPhone" \(ABCDEF01-0123456789ABCDEF\)/);

    registered=[{id:'D1',type:'devices',attributes:{name:'Test iPhone',udid:'ABCDEF01-0123456789ABCDEF',status:'ENABLED'}}];
    requests.length=0;await controller.registerIosDevice(connected);
    assert.deepEqual(requests,['GET devices'],'an enabled device is not registered twice');assert.match(notices.at(-1)!,/already registered and enabled/);
    registered=[{id:'D1',type:'devices',attributes:{name:'Test iPhone',udid:'ABCDEF01-0123456789ABCDEF',status:'DISABLED'}}];
    requests.length=0;approval='Enable device';await controller.registerIosDevice(connected);
    assert.deepEqual(requests,['GET devices','PATCH devices/D1']);
    assert.ok(!lines.join('\n').includes(privateKey.trim().split('\n')[1]));
  } finally { projectPicker=undefined;inputs=[];approval=undefined;controller.dispose(); }
});
test('iOS archives record their build number, warn on reuse, and Bump iOS version goes past local and uploaded builds', async () => {
  const root = await mkdtemp(join(tmpdir(),'MobileFlow ios bump-'));
  await mkdir(join(root,'Demo.xcworkspace'),{recursive:true});await mkdir(join(root,'Demo.xcodeproj'),{recursive:true});
  const pbx=join(root,'Demo.xcodeproj','project.pbxproj');await writeFile(pbx,'MARKETING_VERSION = 1.4; CURRENT_PROJECT_VERSION = 7; PRODUCT_BUNDLE_IDENTIFIER = xyz.kennbuilds.app;');
  const { privateKey } = generateKeyPairSync('ec',{namedCurve:'prime256v1',privateKeyEncoding:{type:'pkcs8',format:'pem'},publicKeyEncoding:{type:'spki',format:'pem'}});
  const values=new Map<string,string>([['mobileflow.appStoreConnect.key.v1',JSON.stringify({issuerId:'57246542-96fe-1a63-e053-0824d011072a',keyId:'2X9R4HXF34',privateKey})]]);
  const secrets={get:async(key:string)=>values.get(key),store:async(key:string,value:string)=>{values.set(key,value);},delete:async(key:string)=>{values.delete(key);}};
  let saved:unknown={};const history={get:()=>saved,set:async(value:unknown)=>{saved=value;}};
  const requests:string[]=[];
  const apple=(async(url:string,init:any={})=>{requests.push(`${init.method ?? 'GET'} ${url.split('?')[0].replace('https://api.appstoreconnect.apple.com/v1/','')}`);
    return new Response(JSON.stringify({data:url.includes('/apps?')?[{id:'A1',type:'apps',attributes:{bundleId:'xyz.kennbuilds.app'}}]:[{id:'b',type:'builds',attributes:{version:'12'}}]}),{status:200});}) as unknown as typeof fetch;
  const processes={run:async()=>({stdout:Buffer.from('{"workspace":{"schemes":["Demo"]}}'),stderr:Buffer.alloc(0)})};
  const controller=new ProjectBuildController({appendLine(){},show(){}} as any,undefined,{processes,secrets,history,fetch:apple,platform:'darwin'});
  selectedFolder=root;selectedFolders=undefined;approvals=[];afterApproval=undefined;vscode.workspace.isTrusted=true;vscode.env.remoteName=undefined;
  projectPicker=items=>items.find(item=>item.label==='App Store'||item.label==='Patch')??items[0];
  try {
    await controller.select();
    assert.ok(allRows(controller).some(row=>row.label==='Bump iOS version\u2026'&&row.command?.command==='mobileflow.bumpIosVersion'));
    approval='Build iOS';autoExit=0;await controller.buildIos(undefined,'ios-archive');
    assert.equal((saved as any)[`${process.platform==='win32'?root.toLowerCase():root}#ios`].versionCode,7,'a successful archive records its build number');
    approval=undefined;await controller.buildIos(undefined,'ios-archive');
    assert.match(lastWarningDetail,/Warning: Build number 7 is not higher than 7, which an archive on \d{4}-\d{2}-\d{2} already used/);

    requests.length=0;approval=undefined;await controller.bumpIosVersion();
    assert.deepEqual(requests,['GET apps','GET builds'],'the account is only read');
    assert.match(lastWarningDetail,/From: 1\.4 \(7\)\nTo: 1\.4\.1 \(13\)\nHighest build archived here: 7 \(\d{4}-\d{2}-\d{2}\)\nApp Store Connect: highest uploaded build 12/);
    assert.equal(await readFile(pbx,'utf8'),'MARKETING_VERSION = 1.4; CURRENT_PROJECT_VERSION = 7; PRODUCT_BUNDLE_IDENTIFIER = xyz.kennbuilds.app;','declining changes nothing');
    approval='Update version';await controller.bumpIosVersion();
    assert.equal(await readFile(pbx,'utf8'),'MARKETING_VERSION = 1.4.1; CURRENT_PROJECT_VERSION = 13; PRODUCT_BUNDLE_IDENTIFIER = xyz.kennbuilds.app;');
    assert.ok(allRows(controller).some(row=>row.label==='iOS version 1.4.1 (13)'));
  } finally { projectPicker=undefined;autoExit=null;approval=undefined;controller.dispose(); await rm(root,{recursive:true,force:true}); }
});
test('Update Google Play store listing sends nothing until confirmed, then updates text and images in one edit', async () => {
  const root = await mkdtemp(join(tmpdir(),'MobileFlow play listing-'));
  await mkdir(join(root,'app'),{recursive:true});
  await writeFile(join(root,'settings.gradle'),'');await writeFile(join(root,'gradlew'),'#!/bin/sh\nexit 0');await chmod(join(root,'gradlew'),0o755);await writeFile(join(root,'gradlew.bat'),'@exit /b 0');
  await writeFile(join(root,'app/build.gradle'),'plugins { id "com.android.application" }\nandroid { defaultConfig { applicationId "xyz.kennbuilds.app"; versionCode 46 } }');
  const listing=join(root,'fastlane/metadata/android/en-US');await mkdir(join(listing,'images/phoneScreenshots'),{recursive:true});
  await writeFile(join(listing,'title.txt'),'MobileFlow Demo');await writeFile(join(listing,'images/phoneScreenshots/1.png'),'PNG');
  const { privateKey } = generateKeyPairSync('rsa',{modulusLength:2048,privateKeyEncoding:{type:'pkcs8',format:'pem'},publicKeyEncoding:{type:'spki',format:'pem'}});
  const values=new Map<string,string>([['mobileflow.play.serviceAccount.v1',JSON.stringify({type:'service_account',client_email:'publisher@demo.iam.gserviceaccount.com',private_key:privateKey})]]);
  const secrets={get:async(key:string)=>values.get(key),store:async(key:string,value:string)=>{values.set(key,value);},delete:async(key:string)=>{values.delete(key);}};
  const requests:string[]=[];const app='https://androidpublisher.googleapis.com/androidpublisher/v3/applications/xyz.kennbuilds.app';const upload='https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications/xyz.kennbuilds.app';
  const google=(async(url:string,init:any={})=>{
    const method=init.method ?? 'GET';requests.push(`${method} ${url.replace(upload,'UPLOAD').replace(app,'')}`);const json=(value:unknown)=>new Response(JSON.stringify(value),{status:200});
    if(url.startsWith('https://oauth2.googleapis.com/'))return json({access_token:'ya29.listing-token'});
    if(url.endsWith('/edits'))return json({id:'e1'});
    if(url.endsWith('/edits/e1/listings'))return json({listings:[]});
    return json({});
  }) as unknown as typeof fetch;
  const lines:string[]=[];const controller=new ProjectBuildController({appendLine:(line:string)=>lines.push(line),show(){}} as any,undefined,{secrets,fetch:google});
  selectedFolder=root;selectedFolders=undefined;approvals=[];afterApproval=undefined;vscode.workspace.isTrusted=true;vscode.env.remoteName=undefined;
  try {
    await controller.select();
    assert.ok(allRows(controller).some(row=>row.label==='Update Google Play store listing...'.replace('...','\u2026')&&row.command?.command==='mobileflow.syncPlayListing'));
    inputs=['xyz.kennbuilds.app'];approval=undefined;await controller.syncPlayListing();
    assert.match(lastWarningDetail,/App: xyz\.kennbuilds\.app\nen-US: title; 1 phoneScreenshots\nService account: publisher@demo/);
    assert.equal(requests.length,0);

    inputs=['xyz.kennbuilds.app'];approval='Update store listing';await controller.syncPlayListing();
    assert.deepEqual(requests.filter(request=>!request.includes('oauth2')),['POST /edits','GET /edits/e1/listings','PUT /edits/e1/listings/en-US','DELETE /edits/e1/listings/en-US/phoneScreenshots','POST UPLOAD/edits/e1/listings/en-US/phoneScreenshots?uploadType=media','POST /edits/e1:commit']);
    assert.ok(allRows(controller).some(row=>row.label==='Google Play store listing updated'));
    assert.match(lines.join('\n'),/1 text update\(s\), 1 image\(s\) uploaded/);assert.ok(!lines.join('\n').includes('ya29.listing-token'));
  } finally { projectPicker=undefined;inputs=[];approval=undefined;controller.dispose(); await rm(root,{recursive:true,force:true}); }
});
test('a release pipeline confirms once, then bumps, builds and verifies; a debug-signed output fails it', async () => {
  const { builtinReleasePipelines } = require('../src/workflows/releasePipeline') as typeof import('../src/workflows/releasePipeline');
  const root = await mkdtemp(join(tmpdir(),'MobileFlow release pipeline-'));
  await mkdir(join(root,'app/build/outputs/bundle/release'),{recursive:true});
  await writeFile(join(root,'settings.gradle'),'');await writeFile(join(root,'gradlew'),'#!/bin/sh\nexit 0');await chmod(join(root,'gradlew'),0o755);await writeFile(join(root,'gradlew.bat'),'@exit /b 0');
  const script='plugins { id "com.android.application" }\nandroid {\n  defaultConfig {\n    versionCode 9\n    versionName "1.4"\n  }\n}\n';
  await writeFile(join(root,'app/build.gradle'),script);await writeFile(join(root,'app/build/outputs/bundle/release/app-release.aab'),'AAB');
  let owner='CN=Kenn Builds';
  const processes={run:async()=>({stdout:Buffer.from(`Signer #1:\nOwner: ${owner}\n\t SHA256: ED:E5:B4:99\n`),stderr:Buffer.alloc(0)})};
  const findTools=async()=>({java:'/jdk/bin/java',keytool:'/jdk/bin/keytool',apksignerJar:'/sdk/lib/apksigner.jar'});
  let saved:unknown;const history={get:()=>saved,set:async(value:unknown)=>{saved=value;}};
  const lines:string[]=[];const controller=new ProjectBuildController({appendLine:(line:string)=>lines.push(line),show(){}} as any,undefined,{processes,findTools,history});
  selectedFolder=root;selectedFolders=undefined;approvals=[];afterApproval=undefined;vscode.workspace.isTrusted=true;vscode.env.remoteName=undefined;
  const pipeline=builtinReleasePipelines.find(item=>item.id==='release-aab-play')!;
  try {
    await controller.select();const before=executions.length;
    approval=undefined;assert.equal(await controller.runReleasePipeline(pipeline),undefined);
    assert.equal(await readFile(join(root,'app/build.gradle'),'utf8'),script);assert.equal(executions.length,before);
    assert.match(lastWarningDetail,/1\. Bump versionCode: 1\.4 \(9\) → 1\.4 \(10\), editing build\.gradle\n2\. Build release AAB: .*bundleRelease.*\n3\. Verify signatures: every output must be signed with a release key/);

    approval='Run pipeline';autoExit=0;
    const outcome=(await controller.runReleasePipeline(pipeline))!;
    assert.equal(outcome.state,'succeeded');assert.deepEqual(outcome.steps.map(step=>step.state),['succeeded','succeeded','succeeded']);
    assert.match(outcome.steps[2].message!,/1 output\(s\) signed with a release key \(SHA-256 ED:E5:B4:99/);
    assert.equal(executions.length,before+1);assert.deepEqual(executions.at(-1).task.execution.args.map((arg:any)=>arg.value ?? arg),['bundleRelease','--console=plain','--no-daemon']);
    assert.equal(await readFile(join(root,'app/build.gradle'),'utf8'),script.replace('versionCode 9','versionCode 10'));
    assert.equal(Object.values(saved as Record<string,any>)[0].versionCode,10);
    assert.ok(allRows(controller).some(row=>row.label==='Release AAB for Google Play: succeeded'));

    owner='C=US, O=Android, CN=Android Debug';
    const failed=(await controller.runReleasePipeline(pipeline))!;
    assert.equal(failed.state,'failed');assert.deepEqual(failed.steps.map(step=>step.state),['succeeded','succeeded','failed']);
    assert.match(failed.steps[2].message!,/app-release\.aab: debug key/);assert.match(errors.at(-1)!,/Release AAB for Google Play: failed/);
  } finally { autoExit=null;approval=undefined;controller.dispose(); await rm(root,{recursive:true,force:true}); }
});
test('EAS build profiles are confirmed, preserve native setup and refuse changed configuration or missing prerequisites', async () => {
  const root = await mkdtemp(join(tmpdir(), 'MobileFlow EAS flow-'));
  const manifest = { dependencies: { expo: '*', 'expo-dev-client': '*' } };
  await writeFile(join(root, 'package.json'), JSON.stringify(manifest));
  const lines: string[] = [];
  const controller = new ProjectBuildController({ appendLine: (line: string) => lines.push(line), show() {} } as any, undefined, {
    planEas: async (project, profile, platform) => ({ ...project, directory: project.root, command: 'eas', args: ['build', '--profile', profile.name, '--platform', platform, '--wait'], shell: false, label: `EAS ${profile.name}` })
  });
  selectedFolder = root; selectedFolders = undefined; projectPicker = undefined; approvals = []; afterApproval = undefined;
  vscode.workspace.isTrusted = true; vscode.env.remoteName = undefined;
  const before = executions.length;
  try {
    await controller.select();
    assert.ok(allRows(controller).some(row => row.command?.command === 'mobileflow.buildEasProfile'));
    approval = undefined; await controller.setUpEasProfiles();
    await assert.rejects(readFile(join(root, 'eas.json')));
    approval = 'Create EAS profiles'; await controller.setUpEasProfiles();
    const config = await readFile(join(root, 'eas.json'), 'utf8');
    await controller.setUpEasProfiles(); assert.match(errors.at(-1)!, /already exists/);
    assert.equal(await readFile(join(root, 'eas.json'), 'utf8'), config);

    approval = undefined; await controller.buildEasProfile(); assert.equal(executions.length, before);
    assert.match(lastWarningDetail, /Uploads project source to Expo/);
    assert.match(lastWarningDetail, /cloud build may continue/);
    approval = 'Build on EAS'; autoExit = 0;
    projectPicker = items => items.find(item => item.value === 'ios') ?? items.find(item => item.profile?.name === 'preview') ?? items[0];
    await controller.buildEasProfile();
    assert.equal(executions.length, before + 1);
    assert.deepEqual((executions.at(-1)!.task.execution as Execution).args, ['build', '--profile', 'preview', '--platform', 'ios', '--wait']);
    await assert.rejects(readFile(join(root, 'android', 'settings.gradle')));

    afterApproval = () => writeFileSync(join(root, 'eas.json'), config + '\n');
    await controller.buildEasProfile(); assert.match(errors.at(-1)!, /configuration changed/);
    assert.equal(executions.length, before + 1); afterApproval = undefined;

    projectPicker = undefined;
    await writeFile(join(root, 'package.json'), JSON.stringify({ dependencies: { expo: '*' } }));
    await controller.buildEasProfile(); assert.match(errors.at(-1)!, /needs expo-dev-client/);
    assert.equal(executions.length, before + 1);
    vscode.workspace.isTrusted = false; await controller.buildEasProfile(); assert.match(errors.at(-1)!, /Trust the workspace/);
    assert.equal(executions.length, before + 1);
    assert.ok(lines.some(line => line.includes('cloud build may continue')));

    vscode.workspace.isTrusted = true;
    await writeFile(join(root, 'package.json'), JSON.stringify(manifest));
    beforeTaskExit = () => controller.cancel();
    await controller.buildEasProfile();
    assert.ok(allRows(controller).some(row => row.label === 'EAS task stopped; check cloud build status'));
  } finally {
    approval = undefined; autoExit = null; projectPicker = undefined; afterApproval = undefined; beforeTaskExit = undefined; vscode.workspace.isTrusted = true;
    controller.dispose(); await rm(root, { recursive: true, force: true });
  }
});

test('Export to GitHub Actions writes a new workflow file at the repository root and never overwrites it', async () => {
  const { builtinReleasePipelines } = require('../src/workflows/releasePipeline') as typeof import('../src/workflows/releasePipeline');
  const repo = await mkdtemp(join(tmpdir(),'MobileFlow actions export-'));const root=join(repo,'apps','demo');
  await mkdir(join(repo,'.git'),{recursive:true});await mkdir(join(root,'app'),{recursive:true});
  await writeFile(join(root,'settings.gradle'),'');await writeFile(join(root,'gradlew'),'#!/bin/sh');await chmod(join(root,'gradlew'),0o755);await writeFile(join(root,'gradlew.bat'),'@exit /b 0');
  await writeFile(join(root,'app/build.gradle'),'plugins { id "com.android.application" }');
  const lines:string[]=[];const controller=new ProjectBuildController({appendLine:(line:string)=>lines.push(line),show(){}} as any);
  selectedFolder=root;selectedFolders=undefined;approvals=[];afterApproval=undefined;vscode.workspace.isTrusted=true;vscode.env.remoteName=undefined;
  const pipeline=builtinReleasePipelines.find(item=>item.id==='release-aab-play')!;
  const file=join(repo,'.github','workflows','mobileflow-release-aab-play.yml');
  try {
    await controller.select();
    approval=undefined;assert.equal(await controller.exportPipelineToActions(pipeline),undefined);
    await assert.rejects(readFile(file,'utf8'));
    assert.match(lastWarningDetail,/Add these repository secrets before running it:\nMOBILEFLOW_UPLOAD_KEYSTORE_BASE64/);assert.match(lastWarningDetail,/Note: The Bump version step is not exported/);

    approval='Create workflow file';assert.equal(await controller.exportPipelineToActions(pipeline),file);
    const yaml=await readFile(file,'utf8');assert.match(yaml,/^# Generated by MobileFlow from the release pipeline "Release AAB for Google Play"/);
    assert.match(yaml,/working-directory: "apps\/demo"/);
    const log=lines.join('\n');assert.match(log,/MOBILEFLOW_UPLOAD_KEYSTORE_BASE64: Your upload keystore/);assert.match(log,/README under "GitHub Actions export"/);

    await writeFile(file,'# my edits\n');
    await controller.exportPipelineToActions(pipeline);
    assert.match(errors.at(-1)!,/already exists\. Delete or rename it first/);assert.equal(await readFile(file,'utf8'),'# my edits\n');

    await rm(join(repo,'.git'),{recursive:true,force:true});
    await controller.exportPipelineToActions(pipeline);assert.match(errors.at(-1)!,/is not inside a Git repository/);
  } finally { approval=undefined;controller.dispose(); await rm(repo,{recursive:true,force:true}); }
});
