import * as vscode from 'vscode';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, chmod, access } from 'node:fs/promises';
import { join } from 'node:path';
import { extensionId } from './extensionIdentity';

/** No real Gradle, SDK tools, user projects or devices are executed. */
export async function run(): Promise<void> {
  const extension=vscode.extensions.getExtension(extensionId);assert.ok(extension);await extension.activate();
  const directory=await mkdtemp(join(process.env.MOBILEFLOW_REVIEW_ROOT||extension.extensionPath,'artifacts','sdk-handoff-host-'));
  const tools=require(join(extension.extensionPath,'out/src/build/projectBuild')) as typeof import('../src/build/projectBuild');
  const {BuildTaskRunner}=require(join(extension.extensionPath,'out/src/build/BuildTaskRunner')) as typeof import('../src/build/BuildTaskRunner');const runner=new BuildTaskRunner();
  const report:{status:string;scope:string;checks:string[];error?:string}={status:'PENDING',scope:'Installed task-local SDK environment handoff with synthetic wrapper; actual app Gradle failure remains undiagnosed',checks:[]};
  let timeout:ReturnType<typeof setTimeout>|undefined;
  const prior={home:process.env.ANDROID_HOME,root:process.env.ANDROID_SDK_ROOT};
  try{
    assert.equal(process.platform,'linux');const sdk=join(directory,'SDK with spaces');await mkdir(sdk);await mkdir(join(directory,'app'));
    await writeFile(join(directory,'settings.gradle'),'');await writeFile(join(directory,'app/build.gradle'),'plugins { id "com.android.application" }');
    const wrapper=join(directory,'gradlew');await writeFile(wrapper,"#!/usr/bin/python3\nimport os,sys\nfrom pathlib import Path\nassert sys.argv[1:]==['assembleDebug','--console=plain','--no-daemon']\nexpected=str(Path.cwd()/'SDK with spaces')\nassert os.environ['ANDROID_HOME']==expected\nassert os.environ['ANDROID_SDK_ROOT']==expected\np=Path.cwd()/'app/build/outputs/apk/debug/app-debug.apk'\np.parent.mkdir(parents=True,exist_ok=True)\np.write_text('Synthetic output; not an installable APK')\n");await chmod(wrapper,0o755);
    const project=await tools.detectBuildProject(directory),plan=await tools.planBuild(project,process.platform,process.env,sdk);assert.deepEqual(plan.env,{ANDROID_HOME:sdk,ANDROID_SDK_ROOT:sdk});report.checks.push('Exact packaged build planner supplies the configured SDK as task-local Android environment');
    await Promise.race([runner.run(plan),new Promise<never>((_,reject)=>{timeout=setTimeout(()=>{runner.cancel();reject(Error('SDK handoff fixture timed out'));},30000);})]);
    assert.equal((await tools.findBuildApks(project)).length,1);report.checks.push('Real VS Code process task receives both SDK variables intact, including a path with spaces');
    await assert.rejects(access(join(directory,'local.properties')),{code:'ENOENT'});assert.equal(process.env.ANDROID_HOME,prior.home);assert.equal(process.env.ANDROID_SDK_ROOT,prior.root);report.checks.push('Parent environment is unchanged and project local.properties is not created');report.status='PASS';
  }catch(error){report.status='FAIL';report.error=error instanceof Error?error.message:String(error);throw error;}
  finally{clearTimeout(timeout);runner.dispose();await writeFile(join(directory,'results.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({...report,directory},null,2));}
}
