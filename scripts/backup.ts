import { DatabaseSync, backup } from 'node:sqlite';
import { mkdirSync, existsSync, chmodSync, mkdtempSync, linkSync, rmSync, closeSync, openSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadConfig } from '../src/config.ts';

export async function backupLedger(output?:string){
  const source=resolve(loadConfig().databasePath);
  const destination=resolve(output??'backups/gateway-'+new Date().toISOString().replace(/[:.]/g,'-')+'.sqlite');
  if(!existsSync(source))throw new Error('Ledger does not exist');
  if(existsSync(destination))throw new Error('Backup destination already exists');
  mkdirSync(dirname(destination),{recursive:true,mode:0o700});
  // Build and verify a private temporary backup on the destination filesystem.
  // An exclusive hard-link publishes the verified snapshot without overwriting
  // a concurrently created file or following a destination symlink.
  const staging=mkdtempSync(join(dirname(destination),'.hub-backup-'));
  const temporary=join(staging,'ledger.sqlite');
  try{
    closeSync(openSync(temporary,'wx',0o600));
    const db=new DatabaseSync(source,{readOnly:true});
    try{await backup(db,temporary);}finally{db.close();}
    if(process.platform!=='win32')chmodSync(temporary,0o600);
    const check=new DatabaseSync(temporary,{readOnly:true});
    try{if(check.prepare('PRAGMA quick_check').get()?.quick_check!=='ok')throw new Error('Backup integrity check failed');}finally{check.close();}
    try{linkSync(temporary,destination);}
    catch(e){if((e as NodeJS.ErrnoException).code==='EEXIST')throw new Error('Backup destination already exists');throw e;}
    console.log('Verified SQLite backup:',destination);
  }finally{rmSync(staging,{recursive:true,force:true});}
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url)await backupLedger(process.argv[2]);
