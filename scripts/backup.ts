import { DatabaseSync, backup } from 'node:sqlite';
import { mkdirSync, existsSync, chmodSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadConfig } from '../src/config.ts';
export async function backupLedger(output?:string){
const source=resolve(loadConfig().databasePath);
const destination=resolve(output??'backups/gateway-'+new Date().toISOString().replace(/[:.]/g,'-')+'.sqlite');
if(!existsSync(source))throw new Error('Ledger does not exist');
if(existsSync(destination))throw new Error('Backup destination already exists');
mkdirSync(dirname(destination),{recursive:true,mode:0o700});
const db=new DatabaseSync(source,{readOnly:true});
try{await backup(db,destination);}finally{db.close();}
if(process.platform!=='win32')chmodSync(destination,0o600);
const check=new DatabaseSync(destination,{readOnly:true});
try{if(check.prepare('PRAGMA quick_check').get()?.quick_check!=='ok')throw new Error('Backup integrity check failed');}finally{check.close();}
console.log('Verified SQLite backup:',destination);
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url)await backupLedger(process.argv[2]);
