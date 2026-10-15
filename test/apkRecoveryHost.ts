import * as vscode from 'vscode';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { extensionId } from './extensionIdentity';
export async function run():Promise<void>{
 const extension=vscode.extensions.getExtension(extensionId);assert.ok(extension);await extension.activate();
 const root=process.env.MOBILEFLOW_REVIEW_ROOT!;const directory=await mkdtemp(join(root,'artifacts','apk-recovery-host-'));
 const load=(name:string)=>require(join(extension.extensionPath,'out/src',name));
 const {ProcessRunner}=load('utils/processRunner'),runner=new ProcessRunner();
 const {BuildTaskRunner}=load('build/BuildTaskRunner'),taskRunner=new BuildTaskRunner();
 const report:{status:string;checks:string[];scope:string;error?:string}={status:'PENDING',checks:[],scope:'Installed Linux package, synthetic APK metadata and build tools only. No real app, signing keys, publication or device operation.'};
 try{
  const sdk=join(directory,'SDK with spaces'),bin=join(sdk,'build-tools','36.0.0');await mkdir(bin,{recursive:true});
  const tool=join(bin,'aapt2');await writeFile(tool,"#!/usr/bin/python3\nimport sys\nassert sys.argv[1:3]==['dump','badging']\nprint(\"package: name='com.example.fixture.debug' versionCode='1'\")\nprint(\"launchable-activity: name='com.example.fixture.MainActivity' label='' icon=''\")\n");await chmod(tool,0o755);
  const apk=join(directory,'fixture.apk');await writeFile(apk,'Synthetic; not an installable APK');
  const identity=await load('platforms/android/apkIdentity').readApkIdentity(apk,sdk,runner);assert.equal(identity.packageId,'com.example.fixture.debug');
  const resolved=await load('platforms/android/apkIdentity').resolveWorkflowApks({version:1,id:'fixture',name:'Fixture',steps:[{type:'install',apkPath:apk},{type:'launch',packageId:''}]},()=>Promise.resolve(identity));assert.equal(resolved.steps[1].activity,'com.example.fixture.MainActivity');report.checks.push('Installed metadata reader executes structured aapt2 command and resolves exact APK package/launcher');
  await mkdir(join(directory,'app'));await writeFile(join(directory,'settings.gradle'),'');await writeFile(join(directory,'app/build.gradle'),'plugins { id "com.android.application" }');
  const gradle=join(directory,'gradlew');await writeFile(gradle,"#!/usr/bin/python3\nimport sys\nfrom pathlib import Path\nassert sys.argv[1] in ['assembleRelease','bundleRelease']\nassert sys.argv[2:]==['--console=plain','--no-daemon']\nkind='apk' if sys.argv[1]=='assembleRelease' else 'bundle'\next='apk' if kind=='apk' else 'aab'\np=Path('app/build/outputs')/kind/'release'/('app-release.'+ext)\np.parent.mkdir(parents=True,exist_ok=True)\np.write_text('Synthetic artifact')\n");await chmod(gradle,0o755);
  const tools=load('build/projectBuild'),project=await tools.detectBuildProject(directory);
  for(const variant of ['release-apk','release-aab']){const plan=await tools.planBuild(project,process.platform,process.env,sdk,variant);await taskRunner.run(plan);const outputs=await tools.findBuildApks(project,variant);assert.equal(outputs.length,1);assert.ok(outputs[0].endsWith(variant==='release-aab'?'.aab':'.apk'));report.checks.push(`Installed ${variant} planner, real VS Code task and matching artifact discovery passed`);}
  const commands=await vscode.commands.getCommands(true);assert.ok(commands.includes('mobileflow.buildReleaseApk'));assert.ok(commands.includes('mobileflow.buildReleaseAab'));report.status='PASS';
 }catch(error){report.status='FAIL';report.error=error instanceof Error?error.message:String(error);throw error;}
 finally{runner.dispose();taskRunner.dispose();await writeFile(join(directory,'results.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({...report,directory}));}
}
