import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, chmodSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
const { parseArgs, resolveCli } = require(resolve(__dirname, '../../scripts/install-local.cjs'));

test('local installer preserves profile arguments and rejects unsupported flags', () => {
  assert.deepEqual(parseArgs(['--profile','My Profile','--extensions-dir','/tmp/extensions with spaces']).profileArgs,['--profile','My Profile','--extensions-dir','/tmp/extensions with spaces']);
  for (const args of [['--unknown','value'],['--profile'],['--profile','--force']]) assert.throws(()=>parseArgs(args),/Options:/);
});
test('Windows local installation uses the official CLI without a shell or interpolated .cmd paths', () => {
  const base='C:\\Program Files\\Microsoft VS Code';
  const files = new Set([base+'\\bin\\code.cmd',base+'\\Code.exe',base+'\\resources\\app\\out\\cli.js']);
  const cli=resolveCli(undefined,'win32',{Path:base+'\\bin'},(file:string)=>files.has(file));
  assert.equal(cli.file,base+'\\Code.exe');assert.deepEqual(cli.prefix,[base+'\\resources\\app\\out\\cli.js']);assert.equal(cli.env.ELECTRON_RUN_AS_NODE,'1');
  assert.throws(()=>resolveCli(undefined,'win32',{PATH:''},()=>false),/CLI was not found/);
});
function fixture() {
  const root=mkdtempSync(join(tmpdir(),'MobileFlow install with spaces-'));mkdirSync(join(root,'scripts'));
  copyFileSync(resolve(__dirname,'../../scripts/install-local.cjs'),join(root,'scripts/install-local.cjs'));
  writeFileSync(join(root,'package.json'),JSON.stringify({name:'mobileflow',publisher:'jenga',version:'0.4.0',engines:{vscode:'^1.95.0'}}));
  writeFileSync(join(root,'scripts/package.cjs'),`const fs=require('node:fs'),path=require('node:path');if(process.env.MOBILEFLOW_FIXTURE_MODE==='build-fail')process.exit(7);fs.writeFileSync(path.join(__dirname,'..',process.argv[2]),'synthetic package fixture',{flag:'wx'});`);
  const cli=join(root,'fake code');
  writeFileSync(cli,`#!${process.execPath}\nconst fs=require('node:fs');const args=process.argv.slice(2),mode=process.env.MOBILEFLOW_FIXTURE_MODE;fs.appendFileSync(${JSON.stringify(join(root,'cli-calls.jsonl'))},JSON.stringify(args)+'\\n');if(args.includes('--version'))console.log(mode==='old-editor'?'1.94.0':'1.141.0');else if(args.includes('--install-extension')){if(mode==='install-fail'){console.error('Fixture install refused');process.exit(9);}console.log('Installed fixture');}else if(args.includes('--list-extensions'))console.log(mode==='verify-fail'?'other.extension@1.0.0':'jenga.mobileflow@0.4.0\\nmobileflow-local.mobileflow@0.4.0-preview.1');else process.exit(12);`);
  chmodSync(cli,0o755);
  const run=(mode='')=>spawnSync(process.execPath,[join(root,'scripts/install-local.cjs'),'--code-path',cli,'--profile','Local Review'],{cwd:tmpdir(),encoding:'utf8',env:{...process.env,MOBILEFLOW_FIXTURE_MODE:mode}});
  return {root,run};
}
test('local reinstall builds a fresh package, forces the same version and preserves old packages and data', {skip:process.platform==='win32'}, t => {
  const f=fixture();t.after(()=>rmSync(f.root,{recursive:true,force:true}));
  writeFileSync(join(f.root,'baseline.vsix'),'preserve baseline');writeFileSync(join(f.root,'workflow-data.json'),'preserve workflow data');
  for(let count=0;count<2;count++){const result=f.run();assert.equal(result.status,0,result.stderr);assert.match(result.stdout,/Local installation verified/);assert.match(result.stdout,/legacy MobileFlow/);}
  assert.equal(readdirSync(f.root).filter(file=>file.endsWith('.vsix')).length,3);
  assert.equal(readFileSync(join(f.root,'baseline.vsix'),'utf8'),'preserve baseline');assert.equal(readFileSync(join(f.root,'workflow-data.json'),'utf8'),'preserve workflow data');
  const calls=readFileSync(join(f.root,'cli-calls.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line));
  const installs=calls.filter(args=>args.includes('--install-extension'));assert.equal(installs.length,2);
  for(const args of installs){assert.ok(args.includes('--force'));assert.deepEqual(args.slice(0,2),['--profile','Local Review']);assert.ok(args[args.indexOf('--install-extension')+1].startsWith(f.root));}
  assert.ok(!calls.some(args=>args.includes('--uninstall-extension')));
});
test('local installation reports old editors, packaging failures and failed installation verification', {skip:process.platform==='win32'}, t=>{
  const f=fixture();t.after(()=>rmSync(f.root,{recursive:true,force:true}));
  for(const [mode,pattern] of [['old-editor',/Update VS Code/],['build-fail',/packaging failed/],['install-fail',/install refused/],['verify-fail',/did not confirm/]] as const){const result=f.run(mode);assert.notEqual(result.status,0);assert.match(result.stderr,pattern);}
  assert.equal(existsSync(join(f.root,'artifacts')),false);
});
