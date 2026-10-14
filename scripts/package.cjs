// Explicit output name, no baseline overwrites and no global dependency lookup.
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),name=process.argv[2];
try {
 if(!name || !/^[A-Za-z0-9][A-Za-z0-9._-]*\.vsix$/.test(name)) throw Error('Specify a new VSIX filename: npm run package -- mobileflow-NEW-preview.vsix');
 const output=path.join(root,name);
 if(fs.existsSync(output)) throw Error('Refusing to overwrite existing VSIX: '+name);
 const base=path.join(root,'artifacts','packaging');fs.mkdirSync(base,{recursive:true});const staging=fs.mkdtempSync(path.join(base,'ios-preview-'));
 const staged=path.join(staging,name);
 execFileSync(process.execPath,[path.join(root,'node_modules','@vscode','vsce','vsce'),'package','--allow-missing-repository','--out',staged],{cwd:root,stdio:'inherit',windowsHide:true});
 fs.copyFileSync(staged,output,fs.constants.COPYFILE_EXCL);console.log('Created '+output+'; staging preserved at '+staging);
} catch(error){ console.error(error.message);process.exitCode=1; }
