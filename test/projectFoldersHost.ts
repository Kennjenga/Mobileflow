import * as vscode from 'vscode';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { extensionId } from './extensionIdentity';

/** Tests exact installed native tree rows and persistence using disposable project folders. */
export async function run(): Promise<void> {
  const extension=vscode.extensions.getExtension(extensionId);assert.ok(extension);await extension.activate();
  const directory=await mkdtemp(join(process.env.MOBILEFLOW_REVIEW_ROOT||extension.extensionPath,'artifacts','project-folders-host-'));
  const a=join(directory,'First app'),b=join(directory,'Second APK folder');await mkdir(a);await mkdir(b);
  const manifest='{"dependencies":{"expo":"fixture","react-native":"fixture"}}';await writeFile(join(a,'package.json'),manifest);await writeFile(join(b,'app-debug.apk'),'synthetic fixture APK');
  let saved=[a,b];const store={get:()=>saved,set:async(value:string[])=>{saved=[...value];}};
  const {ProjectBuildController}=require(join(extension.extensionPath,'out/src/build/ProjectBuildController')) as typeof import('../src/build/ProjectBuildController');
  const output=vscode.window.createOutputChannel('MobileFlow project folder verification');const controller=new ProjectBuildController(output,store);let restored:InstanceType<typeof ProjectBuildController>|undefined;
  const report:{status:string;scope:string;checks:string[];error?:string}={status:'PENDING',scope:'Installed project-list tree, scoped commands and persistence with synthetic folders; no builds or device installations',checks:[]};
  try{
    const commands=await vscode.commands.getCommands(true);for(const name of ['addBuildProjects','removeBuildProject'])assert.ok(commands.includes('mobileflow.'+name));
    assert.equal(extension.packageJSON.contributes.views.mobileflow.find((view:{id:string})=>view.id==='mobileflow.projectBuild').name,'Build Projects');
    report.checks.push('Build Projects contributes Add folders and Remove from List commands');
    await controller.restore();const parents=controller.getChildren();assert.equal(parents.length,2);
    for(const parent of parents){const item=controller.getTreeItem(parent);assert.equal(item.collapsibleState,vscode.TreeItemCollapsibleState.Expanded);assert.equal(item.contextValue,'mobileflow.projectFolder');assert.equal(item.tooltip,parent.folder);}
    assert.notEqual(controller.getTreeItem(parents[0]).id,controller.getTreeItem(parents[1]).id);report.checks.push('Several folders render as independent expandable native VS Code tree entries');
    const first=controller.getChildren(parents[0]),second=controller.getChildren(parents[1]);
    assert.equal((first.find(row=>row.command?.command==='mobileflow.buildProject')?.command?.arguments?.[0] as vscode.Uri).fsPath,a);
    assert.equal((second.find(row=>row.label==='Install APK from this folder…')?.command?.arguments?.[0] as vscode.Uri).fsPath,b);assert.ok(!second.some(row=>row.command?.command==='mobileflow.buildProject'));
    report.checks.push('Build and install actions retain their own folder; an APK-only entry requires no project configuration');
    await controller.remove(parents[0]);assert.deepEqual(saved,[b]);assert.equal(await readFile(join(a,'package.json'),'utf8'),manifest);report.checks.push('Removing a folder changes only the saved list and preserves app files');
    restored=new ProjectBuildController(output,store);await restored.restore();assert.equal(restored.getChildren().length,1);assert.equal(restored.getChildren()[0].folder,b);report.checks.push('Saved folder list restores into a fresh controller');report.status='PASS';
  }catch(error){report.status='FAIL';report.error=error instanceof Error?error.message:String(error);throw error;}
  finally{controller.dispose();restored?.dispose();output.dispose();await writeFile(join(directory,'results.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({...report,directory},null,2));}
}
