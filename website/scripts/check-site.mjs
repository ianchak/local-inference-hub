import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
const root=resolve('dist');
const pages=[];
function visit(dir){ for(const name of readdirSync(dir)){const path=join(dir,name);if(statSync(path).isDirectory())visit(path);else if(name.endsWith('.html'))pages.push(path);} }
visit(root);
assert.ok(pages.length >= 14, 'Missing documentation pages');
const missing=[];
for(const page of pages){
  const html=readFileSync(page,'utf8');
  assert.match(html,/<title>[^<]+<\/title>/);
  for(const [,href] of html.matchAll(/(?:href|src)="(\/[^"\s]*)"/g)){
    if(href.startsWith('//'))continue;
    const path=join(root,href.split(/[?#]/)[0]);
    if(![path,path+'.html',join(path,'index.html')].some(existsSync))missing.push(page+': '+href);
  }
}
assert.deepEqual(missing, [], 'Broken internal asset or page links');
const idx=readdirSync(root).find(x=>/^search-index.*\.json$/.test(x));
assert.ok(idx,'Stati search index is missing');
const index=JSON.parse(readFileSync(join(root,idx),'utf8'));
assert.ok(index.documentCount>=14,'Search index is incomplete');
assert.ok(existsSync(join(root,'sitemap.xml')),'Missing sitemap');
console.log('Verified '+pages.length+' HTML pages and '+index.documentCount+' searchable sections.');
