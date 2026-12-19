import { DatabaseSync, backup } from 'node:sqlite';
import { mkdirSync, existsSync, chmodSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { loadConfig } from '../src/config.ts';
const source=resolve(loadConfig().databasePath);
const destination=resolve(process.argv[2]??'backups/gateway-'+new Date().toISOString().replace(/[:.]/g,'-')+'.sqlite');
if(!existsSync(source))throw new Error('Ledger does not exist');
if(existsSync(destination))throw new Error('Backup destination already exists');
mkdirSync(dirname(destination),{recursive:true,mode:0o700});
const db=new DatabaseSync(source,{readOnly:true});
try{await backup(db,destination);}finally{db.close();}
if(process.platform!=='win32')chmodSync(destination,0o600);
const check=new DatabaseSync(destination,{readOnly:true});
try{if(check.prepare('PRAGMA quick_check').get()?.quick_check!=='ok')throw new Error('Backup integrity check failed');}finally{check.close();}
console.log('Verified SQLite backup:',destination);
