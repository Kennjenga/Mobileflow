import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findFolderApks, inspectApk } from '../src/platforms/android/apkFiles';
async function fixture() {
  const root=await mkdtemp(join(tmpdir(),'MobileFlow androidTest project with spaces-'));
  return { root, put:async(file:string,value='fixture APK bytes')=>{await mkdir(join(root,file,'..'),{recursive:true});await writeFile(join(root,file),value);},dispose:()=>rm(root,{recursive:true,force:true}) };
}
test('folder APK discovery handles app roots, build folders and multiple variants without selecting one silently',async()=>{
  const f=await fixture();try{
    await f.put('build/app/outputs/flutter-apk/app-debug.apk');await f.put('android/app/build/outputs/apk/release/app-release.apk');
    await f.put('android/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk');await f.put('android/app/build/intermediates/internal.apk');
    await f.put('node_modules/dependency/fixture.apk');await f.put('empty.apk','');await f.put('app.aab');await f.put('app.apks');
    const all=await findFolderApks(f.root);assert.equal(all.files.length,2);assert.ok(all.files.some(file=>file.path.endsWith('app-debug.apk')));assert.ok(all.files.some(file=>file.path.endsWith('app-release.apk')));
    const output=await findFolderApks(join(f.root,'build/app/outputs/flutter-apk'));assert.equal(output.files.length,1);assert.ok(output.files[0].size>0);assert.ok(output.files[0].modified>0);
  }finally{await f.dispose();}
});
test('APK discovery reports empty, invalid and overly deep folders, and respects cancellation',async()=>{
  const f=await fixture();try{
    assert.deepEqual((await findFolderApks(f.root)).files,[]);await assert.rejects(findFolderApks('relative'),/absolute local/);
    const controller=new AbortController();controller.abort();await assert.rejects(findFolderApks(f.root,controller.signal),/cancelled/);
    await f.put(Array(13).fill('nested').join('/')+'/app.apk');await f.put('app-debug.apk');const result=await findFolderApks(f.root);assert.equal(result.truncated,true);assert.equal(result.files.length,1);
  }finally{await f.dispose();}
});
test('APK fingerprints detect replacement or edits after selection',async()=>{
  const f=await fixture();try{
    await f.put('app.apk');const before=await inspectApk(join(f.root,'app.apk'));await f.put('app.apk','changed and longer fixture APK');assert.notEqual((await inspectApk(before.path)).fingerprint,before.fingerprint);
    await f.put('empty.apk','');await assert.rejects(inspectApk(join(f.root,'empty.apk')),/non-empty regular/);await assert.rejects(inspectApk(join(f.root,'app.aab')),/local .apk/);
  }finally{await f.dispose();}
});
test('automatic APK discovery skips nested symbolic links and cycles', {skip:process.platform==='win32'},async()=>{
  const f=await fixture();try{
    await f.put('real/app.apk');await symlink(f.root,join(f.root,'loop'),'dir');await symlink(join(f.root,'real/app.apk'),join(f.root,'link.apk'));
    assert.equal((await findFolderApks(f.root)).files.length,1);await assert.rejects(inspectApk(join(f.root,'link.apk')),/Symbolic links/);
  }finally{await f.dispose();}
});
