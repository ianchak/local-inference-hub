const dialog = document.querySelector('#search-dialog');
const input = document.querySelector('#search-input');
const results = document.querySelector('#search-results');
const status = document.querySelector('#search-status');
let index;
let pending;
async function loadIndex() {
  if (index) return index;
  if (!pending) {
    const url = document.querySelector('meta[name="stati:search-index"]')?.content;
    if (!url) throw new Error('Search index unavailable');
    pending = fetch(url).then(response => {
      if (!response.ok) throw new Error('Search index unavailable');
      return response.json();
    }).then(data => index = data).catch(error => { pending = undefined; throw error; });
  }
  return pending;
}
async function search() {
  const query = input.value.trim().toLowerCase();
  results.replaceChildren();
  if (!query) { status.textContent = 'Type to search the documentation.'; return; }
  status.textContent = 'Searching…';
  try {
    const data = await loadIndex();
    if (input.value.trim().toLowerCase() !== query) return;
    const terms = query.split(/\s+/);
    const matches = data.documents.map(doc => {
      const title = (doc.title + ' ' + doc.heading).toLowerCase(), text = doc.content.toLowerCase();
      return {doc, score:terms.every(t=>title.includes(t)||text.includes(t))?terms.reduce((s,t)=>s+(title.includes(t)?6:1),0):0};
    }).filter(x=>x.score).sort((a,b)=>b.score-a.score).slice(0,12);
    status.textContent = matches.length ? matches.length + ' matching sections' : 'No results. Try a different phrase.';
    for(const {doc} of matches) {
      if(!doc.url.startsWith('/') || doc.url.startsWith('//')) continue;
      const link = document.createElement('a');
      link.href=(data.basePath||'')+doc.url+(doc.anchor?'#'+encodeURIComponent(doc.anchor):'');
      const heading=document.createElement('strong'); heading.textContent=doc.title+(doc.heading!==doc.title?' · '+doc.heading:'');
      const snippet=document.createElement('small');snippet.textContent=doc.content.slice(0,180);
      link.append(heading,snippet); results.append(link);
    }
  } catch { status.textContent = 'Search is temporarily unavailable. Browse the documentation links instead.'; }
}
function openSearch() { if (!dialog.open) { dialog.showModal(); input.focus(); } }
document.querySelector('[data-search]')?.addEventListener('click',openSearch);
document.querySelector('[data-close-search]')?.addEventListener('click',()=>dialog.close());
input?.addEventListener('input',search);
document.addEventListener('keydown',event=>{
  if(event.key==='Escape'&&dialog.open){event.preventDefault();dialog.close();return;}
  if(event.key==='/'&&!dialog.open&&!['INPUT','TEXTAREA'].includes(document.activeElement?.tagName)){event.preventDefault();openSearch();}
});
for (const source of document.querySelectorAll('[data-copy]')) source.addEventListener('click',async event=>{
  const button=event.currentTarget, code=document.getElementById(button.dataset.copy);
  try { await navigator.clipboard.writeText(code.textContent); button.textContent='Copied'; }
  catch { button.textContent='Select command'; const range=document.createRange();range.selectNodeContents(code);getSelection()?.removeAllRanges();getSelection()?.addRange(range); }
});
if (matchMedia('(max-width: 600px)').matches) document.querySelector('.sidebar details')?.removeAttribute('open');
// Expose copy buttons on real code samples, with a selection fallback.
for (const pre of document.querySelectorAll('.prose pre')) {
  const wrapper=document.createElement('div');wrapper.className='code-wrapper';pre.before(wrapper);wrapper.append(pre);
  const copy=document.createElement('button');copy.className='copy-code';copy.type='button';copy.textContent='Copy';copy.setAttribute('aria-label','Copy code sample');
  copy.addEventListener('click',async()=>{
    try{await navigator.clipboard.writeText(pre.textContent);copy.textContent='Copied';}
    catch{const range=document.createRange();range.selectNodeContents(pre);getSelection()?.removeAllRanges();getSelection()?.addRange(range);copy.textContent='Select';}
  });
  wrapper.append(copy);
}
