import * as vscode from 'vscode';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { extensionId } from './extensionIdentity';

/** Device-free installed-host qualification. Synthetic compilers execute only in disposable folders. */
export async function run(): Promise<void> {
  const extension = vscode.extensions.getExtension(extensionId); assert.ok(extension); await extension.activate();
  const reviewRoot = process.env.MOBILEFLOW_REVIEW_ROOT || extension.extensionPath;
  const directory = await mkdtemp(join(reviewRoot, 'artifacts', 'project-build-host-'));
  const report: {status: string; scope: string; checks: string[]; directory: string; error?: string} = { status:'PENDING', scope:'Local Linux installed-host task orchestration with synthetic compiler fixtures; no real SDK builds or device actions', checks:[], directory };
  const projectTools = require(join(extension.extensionPath, 'out/src/build/projectBuild')) as typeof import('../src/build/projectBuild');
  const { BuildTaskRunner } = require(join(extension.extensionPath, 'out/src/build/BuildTaskRunner')) as typeof import('../src/build/BuildTaskRunner');
  const runner = new BuildTaskRunner();
  const put = async (root: string, file: string, value: string) => { await mkdir(join(root, file, '..'), {recursive:true}); await writeFile(join(root,file),value); };
  const bounded = async (promise: Promise<void>) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try { await Promise.race([promise,new Promise<never>((_resolve,reject)=>{timer=setTimeout(()=>{runner.cancel();reject(Error('Fixture build task timed out'));},30_000);})]); }
    finally {clearTimeout(timer);}
  };
  try {
    assert.equal(process.platform,'linux','This fixture currently qualifies Linux task execution only');
    const registered=await vscode.commands.getCommands(true);
    for(const name of ['selectBuildProject','buildProject','cancelProjectBuild','showBuildOutput'])assert.ok(registered.includes('mobileflow.'+name));
    assert.ok(extension.packageJSON.contributes.views.mobileflow.some((view:{id:string})=>view.id==='mobileflow.projectBuild'));
    report.checks.push('Installed Build Project view and all guided-build commands are contributed and registered');
    await vscode.commands.executeCommand('mobileflow.projectBuild.focus');
    report.checks.push('Installed Build Project sidebar opens');
    for(const kind of ['Flutter','React Native','Native Android'] as const) {
      const root=join(directory,`${kind} app with spaces & symbols`), android=kind==='Native Android'?'':'android/';
      await put(root,android+'settings.gradle','rootProject.name="Fixture"');
      await put(root,android+'app/build.gradle','plugins { id "com.android.application" }');
      const expected=['assembleDebug','--console=plain','--no-daemon'];
      await put(root,android+'gradlew',`#!/usr/bin/python3\nimport sys\nfrom pathlib import Path\nassert sys.argv[1:]==${JSON.stringify(expected)}\np=Path.cwd()/'app/build/outputs/apk/debug/app-debug.apk'\np.parent.mkdir(parents=True,exist_ok=True)\np.write_text('Synthetic fixture output; not an installable APK')\nprint('Synthetic Gradle fixture completed')\n`);
      await chmod(join(root,android+'gradlew'),0o755);
      if(kind==='React Native') {await put(root,'package.json','{"dependencies":{"react-native":"fixture"}}');await put(root,'node_modules/react-native/package.json','{}');}
      if(kind==='Flutter') {
        await put(root,'pubspec.yaml','name: fixture\ndependencies:\n  flutter:\n    sdk: flutter\n');await put(root,'.dart_tool/package_config.json','{}');
        await put(root,'toolbin/flutter',`#!/usr/bin/python3\nimport sys\nfrom pathlib import Path\nassert sys.argv[1:]==['build','apk','--debug','--no-pub']\np=Path.cwd()/'build/app/outputs/flutter-apk/app-debug.apk'\np.parent.mkdir(parents=True,exist_ok=True)\np.write_text('Synthetic fixture output; not an installable APK')\nprint('Synthetic Flutter fixture completed')\n`);await chmod(join(root,'toolbin/flutter'),0o755);
      }
      const project=await projectTools.detectBuildProject(root);assert.equal(project.kind,kind);
      const plan=await projectTools.planBuild(project,process.platform,{...process.env,PATH:join(root,'toolbin')});
      await bounded(runner.run(plan)); const apks=await projectTools.findBuildApks(project);assert.equal(apks.length,1);assert.ok(apks[0].endsWith('app-debug.apk'));
      report.checks.push(`${kind}: exact packaged planner runs a synthetic debug build task and locates fixture output from a path containing spaces and shell symbols`);
      await writeFile(join(directory,'results.json'),JSON.stringify(report,null,2));
    }
    const common={root:directory,directory,kind:'Native Android' as const,shell:false,command:'/usr/bin/python3'};
    await assert.rejects(bounded(runner.run({...common,args:['-c','raise SystemExit(7)']})),/failed \(exit code 7\)/);
    report.checks.push('Real VS Code task process exit code 7 is reported as build failure');
    const pending=runner.run({...common,args:['-c','import time; time.sleep(30)']});await new Promise(resolve=>setTimeout(resolve,700));runner.cancel();await assert.rejects(bounded(pending),/cancelled/);
    report.checks.push('Cancellation terminates only the owned fixture build task and reports cancellation');report.status='PASS';
  } catch(error) {report.status='FAIL';report.error=error instanceof Error?error.message:String(error);throw error;}
  finally {runner.dispose();await writeFile(join(directory,'results.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));}
}
