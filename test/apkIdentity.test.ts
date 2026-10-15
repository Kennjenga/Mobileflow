import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, chmod, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseApkIdentity, readApkIdentity, resolveWorkflowApks } from '../src/platforms/android/apkIdentity';
import { validateWorkflow } from '../src/workflows/validation';
const badging = "package: name='com.example.actual.debug' versionCode='1'\nlaunchable-activity: name='com.example.actual.MainActivity' label='' icon=''\n";
test('APK metadata provides exact application ID and launcher; missing or unsafe identities are rejected',()=>{
 assert.deepEqual(parseApkIdentity(badging),{packageId:'com.example.actual.debug',activity:'com.example.actual.MainActivity'});
 assert.throws(()=>parseApkIdentity("package: name='com.example.app'"),/launcher/);
 assert.throws(()=>parseApkIdentity(badging.replace('com.example.actual.debug','bad;command')),/application ID/);
 assert.throws(()=>parseApkIdentity(badging.replace('com.example.actual.MainActivity','bad;command')),/launcher/);
});
test('automatic app identity binds to preceding APK while preserving explicit multi-app targets and input',async()=>{
 const draft={version:1,id:'auto',name:'Auto',steps:[{type:'install',apkPath:join(tmpdir(),'first.apk')},{type:'launch',packageId:''},{type:'stop',packageId:''},{type:'launch',packageId:'com.other.app'}]};
 const validated=validateWorkflow(draft);let reads=0;
 const resolved=await resolveWorkflowApks(validated,async()=>{reads++;return parseApkIdentity(badging);});
 assert.equal(reads,1);assert.equal(resolved.version,1);if(resolved.version!==1)return;
 assert.deepEqual(resolved.steps[1],{type:'launch',packageId:'com.example.actual.debug',activity:'com.example.actual.MainActivity'});
 assert.deepEqual(resolved.steps[2],{type:'stop',packageId:'com.example.actual.debug'});
 assert.deepEqual(resolved.steps[3],{type:'launch',packageId:'com.other.app'});assert.equal(draft.steps[1].packageId,'');
 assert.throws(()=>validateWorkflow({...draft,steps:[{type:'launch',packageId:''}]}),/valid Android package/);
});
test('APK inspection uses installed SDK aapt2 with structured arguments; missing tools fail before device actions',async()=>{
 const root=await mkdtemp(join(tmpdir(),'MobileFlow APK metadata '));
 try {const apk=join(root,'app with spaces.apk'),tool=join(root,'build-tools','36.0.0',process.platform==='win32'?'aapt2.exe':'aapt2');
 await mkdir(join(root,'build-tools','36.0.0'),{recursive:true});await writeFile(tool,'fixture');await chmod(tool,0o755);await writeFile(apk,'fixture APK');let calls=0;
 const identity=await readApkIdentity(apk,root,{run:async(file,args)=>{calls++;assert.equal(file,tool);assert.deepEqual(args,['dump','badging',apk]);return{stdout:Buffer.from(badging),stderr:Buffer.alloc(0)};}});
 assert.equal(identity.packageId,'com.example.actual.debug');assert.equal(calls,1);
 await assert.rejects(readApkIdentity(apk,join(root,'missing'),{run:async()=>{throw Error('unexpected');}},{}),/Build-Tools/);
 }finally{await rm(root,{recursive:true,force:true});}
});

test('editor accepts automatic identity only after an APK installation',()=>{
 const {validationIssues}=require('../src/editor/validationIssues') as typeof import('../src/editor/validationIssues');
 const draft={version:1 as const,id:'auto',name:'Auto',steps:[{type:'install' as const,apkPath:join(tmpdir(),'app.apk')},{type:'launch' as const,packageId:''}]};
 assert.deepEqual(validationIssues(draft),[]);
 assert.ok(validationIssues({...draft,steps:[{type:'launch',packageId:''}]}).some(issue=>issue.field==='steps.0'));
});
