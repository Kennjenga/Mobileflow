// Explicit output name, no baseline overwrites and no global dependency lookup.
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),args=process.argv.slice(2),marketplace=args.includes('--marketplace'),preRelease=marketplace||args.includes('--pre-release');
const names=args.filter(arg=>!['--marketplace','--pre-release'].includes(arg)),name=names[0];
async function run() {
try {
 if(names.length!==1 || args.filter(arg=>arg==='--marketplace').length>1 || args.filter(arg=>arg==='--pre-release').length>1) throw Error('Specify one new VSIX filename and optional --marketplace or --pre-release.');
 if(!name || !/^[A-Za-z0-9][A-Za-z0-9._-]*\.vsix$/.test(name)) throw Error('Specify a new VSIX filename: npm run package -- mobileflow-NEW-preview.vsix');
 const output=path.join(root,name);
 if(fs.existsSync(output)) throw Error('Refusing to overwrite existing VSIX: '+name);
 if(preRelease && !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8')).version)) throw Error('Pre-release packaging requires a numeric major.minor.patch version.');
 if(marketplace) {
  const review=await require('./check-marketplace.cjs').review(root);
  if(review.status!=='PASS') throw Error('Marketplace packaging blocked: '+review.checks.filter(check=>check.status!=='PASS').map(check=>check.id).join(', ')+'. Run npm run marketplace:check.');
 }
 const base=path.join(root,'artifacts','packaging');fs.mkdirSync(base,{recursive:true});const staging=fs.mkdtempSync(path.join(base,'ios-preview-'));
 const staged=path.join(staging,name),listingReadme='marketplace/README.md';
 execFileSync(process.execPath,[path.join(root,'node_modules','@vscode','vsce','vsce'),'package',...(preRelease?['--pre-release']:[]),...(fs.existsSync(path.join(root,listingReadme))?['--readme-path',listingReadme]:[]),'--githubBranch','master','--out',staged],{cwd:root,stdio:'inherit',windowsHide:true});
 fs.copyFileSync(staged,output,fs.constants.COPYFILE_EXCL);console.log('Created '+output+'; staging preserved at '+staging);
} catch(error){ console.error(error.message);process.exitCode=1; }
}
void run();
