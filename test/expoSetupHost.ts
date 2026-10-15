import * as vscode from 'vscode';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { extensionId } from './extensionIdentity';

/** Uses a synthetic local Expo CLI, never a real app, external template or device. */
export async function run(): Promise<void> {
  const extension=vscode.extensions.getExtension(extensionId);assert.ok(extension);await extension.activate();
  const reviewRoot=process.env.MOBILEFLOW_REVIEW_ROOT||extension.extensionPath;
  const directory=await mkdtemp(join(reviewRoot,'artifacts','expo-setup-host-'));
  const report:{status:string;scope:string;checks:string[];error?:string}={status:'PENDING',scope:'Installed Linux task orchestration with synthetic Expo CLI and Gradle wrappers; real Expo SDK generation/builds remain unqualified',checks:[]};
  const tools=require(join(extension.extensionPath,'out/src/build/projectBuild')) as typeof import('../src/build/projectBuild');
  const {BuildTaskRunner}=require(join(extension.extensionPath,'out/src/build/BuildTaskRunner')) as typeof import('../src/build/BuildTaskRunner');const runner=new BuildTaskRunner();
  const put=async(root:string,file:string,text:string)=>{await mkdir(join(root,file,'..'),{recursive:true});await writeFile(join(root,file),text);};
  let timeout:ReturnType<typeof setTimeout>|undefined;
  const bounded=async(promise:Promise<void>)=>{try{await Promise.race([promise,new Promise<never>((_,reject)=>{timeout=setTimeout(()=>{runner.cancel();reject(Error('Synthetic Expo task timed out'));},30000);})]);}finally{clearTimeout(timeout);}};
  try {
    assert.equal(process.platform,'linux');assert.ok((await vscode.commands.getCommands(true)).includes('mobileflow.prepareAndroidProject'));
    const root=join(directory,'Expo app with spaces & symbols'),pkg='{"dependencies":{"expo":"fixture","react-native":"fixture"}}';
    await put(root,'package.json',pkg);await put(root,'node_modules/react-native/package.json','{}');await put(root,'node_modules/expo/package.json','{"bin":{"expo":"bin/cli"}}');
    const wrapper="#!/usr/bin/python3\nimport sys\nfrom pathlib import Path\nassert sys.argv[1:]==['assembleDebug','--console=plain','--no-daemon']\np=Path.cwd()/'app/build/outputs/apk/debug/app-debug.apk'\np.parent.mkdir(parents=True,exist_ok=True)\np.write_text('Synthetic output; not an installable APK')\n";
    const cli=`const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');assert.deepEqual(process.argv.slice(2),['prebuild','--platform','android','--no-install']);const root=process.cwd();fs.mkdirSync(path.join(root,'android/app'),{recursive:true});fs.writeFileSync(path.join(root,'android/settings.gradle'),'rootProject.name="Fixture"');fs.writeFileSync(path.join(root,'android/app/build.gradle'),'plugins { id "com.android.application" }');fs.writeFileSync(path.join(root,'android/gradlew'),${JSON.stringify(wrapper)},{mode:0o755});console.log('Synthetic Expo native generation completed');`;
    await put(root,'node_modules/expo/bin/cli',cli);
    const initial=await tools.detectBuildProject(root);assert.equal(initial.kind,'Expo');assert.equal(initial.needsAndroidSetup,true);report.checks.push('Missing Expo native project is detected without running or modifying app code');
    const plan=await tools.planExpoAndroidSetup(initial);assert.ok(!plan.shell);assert.ok(plan.args.includes('--no-install'));assert.ok(!plan.args.includes('--clean'));
    await bounded(runner.run(plan));const prepared=await tools.detectBuildProject(root);assert.equal(prepared.needsAndroidSetup,undefined);assert.equal(prepared.kind,'Expo');report.checks.push('Exact packaged setup planner runs only the local synthetic Expo CLI and rechecks generated Android output');
    await bounded(runner.run(await tools.planBuild(prepared)));assert.equal((await tools.findBuildApks(prepared)).length,1);report.checks.push('Prepared Expo fixture follows the existing Gradle debug build and APK discovery flow');
    const blocked=join(directory,'Existing native custom work');await put(blocked,'package.json',pkg);await put(blocked,'android/custom.txt','preserve native customizations');
    await assert.rejects(tools.planExpoAndroidSetup(await tools.detectBuildProject(blocked)),/will not regenerate/);assert.equal(await readFile(join(blocked,'android/custom.txt'),'utf8'),'preserve native customizations');report.checks.push('An incomplete existing native directory is preserved and blocks generation');
    report.status='PASS';
  }catch(error){report.status='FAIL';report.error=error instanceof Error?error.message:String(error);throw error;}
  finally{runner.dispose();await writeFile(join(directory,'results.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({...report,directory},null,2));}
}
