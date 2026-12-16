#!/usr/bin/env node
// Incremental remote-PDF indexer. Passwords/cookies remain in memory only.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import readline from 'node:readline';
import { Writable } from 'node:stream';
const execute = promisify(execFile);
import {ROOT,OUTPUT_DIR,ARCHIVE_URL} from './paths.mjs';
import {archiveElements} from './archive-elements.mjs';
import {publishIndexes} from './publish-indexes.mjs';
const DEFAULT_URL = ARCHIVE_URL;

function decoded(value) { try { return decodeURIComponent(value); } catch { return value; } }
export function pdfIdentity(value) {
 const url = new URL(value);
 if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw Error('PDF links must be HTTP(S) URLs without embedded credentials');
 // Wix stores distinct documents under unique URL paths. Ignore query strings
 // so tracking parameters or refreshed access tokens do not cause reindexing.
 return createHash('sha256').update(url.origin + decoded(url.pathname)).digest('hex');
}
const MONTH_NAMES='January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept|Sep|Oct|Nov|Dec';
export function guessDate(value) {
 const text = decoded(value);
 let match = text.match(/\b((?:19|20)\d{2})[-_](\d{1,2})[-_](\d{1,2})\b/);
 let parts;
 if (match) parts = [+match[1], +match[2], +match[3]];
 else if ((match = text.match(/\b(\d{1,2})[-_](\d{1,2})[-_](\d{2}|\d{4})\b/))) parts = [+match[3] < 100 ? 2000 + +match[3] : +match[3], +match[1], +match[2]];
 else {
  match = text.match(new RegExp('\\b('+MONTH_NAMES+')\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,\\s*|\\s+)((?:19|20)\\d{2})\\b','i'));
  if (match) parts = [+match[3], ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'].indexOf(match[1].slice(0,3).toLowerCase()) + 1, +match[2]];
 }
 if (!parts) return null;
 const date = new Date(Date.UTC(parts[0],parts[1]-1,parts[2]));
 return date.getUTCFullYear()===parts[0] && date.getUTCMonth()===parts[1]-1 && date.getUTCDate()===parts[2] ? date.toISOString().slice(0,10) : null;
}
export function uniqueLinks(links) {
 const found = new Map();
 for (const item of links) {
  const link = typeof item === 'string' ? {url:item} : item;
  const key = pdfIdentity(link.url);
  const previous=found.get(key);
  const quality=item=>item?(guessDate(item.date||'')?4:0)+(guessDate(item.label||'')?2:0)+(item.label?1:0):-1;
  if (quality(link)>quality(previous)) found.set(key, {...link, key});
 }
 return [...found.values()];
}
export function normalizeArchiveElement(record) {
 const label=(record.label||'').replace(/[\u200B-\u200D\uFEFF]/g,'').replace(/\s+/g,' ').trim();
 // An event/program link must not borrow a nearby issue date.
 if(/\b(?:parade|program|programme)\b/i.test(label))return {url:record.url,label};
 let date=guessDate(label)||guessDate(record.url);
 if(!date){
  for(const hint of record.dateHints||[]){
   date=guessDate(/^\d{4}-\d{2}-\d{2}(?:T|$)/.test(hint)?hint.slice(0,10):hint);
   if(date)break;
  }
 }
 if(!date){
  const patterns=[/\b(?:19|20)\d{2}[-_]\d{1,2}[-_]\d{1,2}\b/g,/\b\d{1,2}[-_]\d{1,2}[-_](?:\d{4}|\d{2})\b/g,new RegExp('\\b('+MONTH_NAMES+')\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,\\s*|\\s+)(?:19|20)\\d{2}\\b','gi')];
  for(const context of record.contexts||[]){
   const dates=new Set(patterns.flatMap(pattern=>[...context.matchAll(pattern)].map(match=>guessDate(match[0]))).filter(Boolean));
   if(dates.size===1){date=[...dates][0];break;}
  }
 }
 return {url:record.url,label,...(date?{date}:{})};
}

export function isWeeklyIssue(link) {
 const label=(link.label||'').replace(/[\u200B-\u200D\uFEFF]/g,'').trim();
 if (/\b(?:parade|program|programme)\b/i.test(label)) return false;
 // Unlabelled explicit URLs can still infer their date from the PDF cover.
 return !label || /^(?:(?:read|view|download|open)(?:\s+(?:this|the))?(?:\s+(?:issue|edition|paper|pdf|newspaper))?|pdf)(?:\s*[(]pdf[)])?\s*[↗→]?$/i.test(label) || Boolean(guessDate(label)) || Boolean(link.date && guessDate(link.date)===link.date);
}
export async function downloadWithRetry(download,url,{timeoutMs=10000,retries=2,onRetry=()=>{},wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))}={}) {
 for(let attempt=0;;attempt++) {
  try { return await download(url,{timeoutMs}); }
  catch(error) {
   if(attempt>=retries)throw error;
   onRetry(attempt+1,retries,error);
   await wait(500*(attempt+1));
  }
 }
}
async function atomicJSON(file, value) {
 await fs.mkdir(path.dirname(file), {recursive:true});
 const temp = file + '.' + process.pid + '.tmp';
 await fs.writeFile(temp, JSON.stringify(value) + '\n', {mode:0o600});
 await fs.rename(temp, file);
}
async function readJSON(file, fallback) {
 try { return JSON.parse(await fs.readFile(file,'utf8')); }
 catch (error) { if (error.code === 'ENOENT') return fallback; throw Error('Cannot read valid JSON: '+file); }
}
function validIssue(data) {
 return data && /^\d{4}-\d{2}-\d{2}$/.test(data.issue?.date) && data.issue.pages>0 && Array.isArray(data.pages) && data.pages.length===data.issue.pages && data.pages.every((p,i)=>p.page===i+1 && typeof p.text==='string');
}

export async function syncIssues({links, cacheDir, download, extract, rebuild=false, rebuildRecent=0, limit=Infinity, downloadTimeoutMs=10000, downloadRetries=2, log=console.log}) {
 if(!Number.isSafeInteger(rebuildRecent)||rebuildRecent<0)throw Error('rebuildRecent must be a nonnegative integer');
 if(rebuild&&rebuildRecent)throw Error('Use either --rebuild or --rebuild-recent, not both');
 await fs.mkdir(path.join(cacheDir,'issues'), {recursive:true});
 const manifestFile = path.join(cacheDir,'manifest.json');
 const manifest = await readJSON(manifestFile, {version:1,entries:{}});
 if (manifest.version !== 1 || !manifest.entries) throw Error('Unsupported archive cache format');
 const stats = {discovered:0,added:0,reprocessed:0,skipped:0,ignored:0,failed:0};
 let attempted = 0;
 const failures=[];
 const discovered=uniqueLinks(links),discoveredKeys=new Set(discovered.map(link=>link.key)),currentDates=new Set();
 // Select by issue date, never by the order Wix happens to render its links.
 const recent=new Set();
 if(rebuildRecent){
  const dated=discovered.filter(isWeeklyIssue).map(link=>({link,date:guessDate(link.date||'')||guessDate(link.label||'')||guessDate(link.url)||manifest.entries[link.key]?.date})).filter(item=>item.date);
  dated.sort((a,b)=>b.date.localeCompare(a.date)||a.link.key.localeCompare(b.link.key));
  if(!dated.length)throw Error('Cannot select recent issues: no discovered weekly PDFs have a known issue date');
  for(const {link,date} of dated.slice(0,rebuildRecent)){
   recent.add(link.key);log('Selected for recent rebuild: '+date+' '+link.url);
  }
 }
 const confirmDate=(link,date)=>{if((link.date||guessDate(link.label||''))===date)currentDates.add(date);};
 for (const link of discovered) {
  stats.discovered++;
  if(!isWeeklyIssue(link)){stats.ignored++;log('Skipping non-issue link: '+link.label);continue;}
  const file = path.join(cacheDir,'issues',link.key+'.json');
  const previous = manifest.entries[link.key];
  let cached;
  try { cached = await readJSON(file,null); } catch { cached=null; }
  if (previous && validIssue(cached) && !rebuild && !recent.has(link.key) && !previous.refreshFailure) {
   previous.sourceUrl=link.url; confirmDate(link,cached.issue.date); stats.skipped++; continue;
  }
  if (attempted>=limit) continue;
  attempted++;
  const name = link.label || path.basename(new URL(link.url).pathname);
  log((previous?.refreshFailure?'Retrying failed refresh: ':'Indexing ')+name);
  let temporary;
  try {
   const downloaded = await downloadWithRetry(download,link.url,{
    timeoutMs:downloadTimeoutMs,retries:downloadRetries,
    onRetry:(retry,total,error)=>log('Retry '+retry+'/'+total+' for '+name+': '+error.message)
   });
   const buffer = Buffer.from(downloaded.body);
   if (!buffer.subarray(0,1024).includes(Buffer.from('%PDF-'))) throw Error('Download is not a PDF (possibly a login or error page)');
   temporary = await fs.mkdtemp(path.join(os.tmpdir(),'piedmont-issue-'));
   const input = path.join(temporary,'issue.pdf');
   await fs.writeFile(input,buffer,{mode:0o600});
   if (link.date && (guessDate(link.date)!==link.date || !/^\d{4}-\d{2}-\d{2}$/.test(link.date))) throw Error('Invalid issue date in link list');
   const hint = link.date || guessDate(link.label || '') || guessDate(link.url);
   const data = await extract({input,temporary,url:link.url,date:hint});
   if (!validIssue(data)) throw Error('Extractor did not return a complete issue');
   // Commit only after the PDF has downloaded AND every page has been extracted.
   await atomicJSON(file,data);
   manifest.entries[link.key]={sourceUrl:link.url,label:link.label||'',date:data.issue.date,etag:downloaded.etag||null,indexedAt:new Date().toISOString()};
   await atomicJSON(manifestFile,manifest);
   confirmDate(link,data.issue.date);
   stats[previous?'reprocessed':'added']++;
  } catch (error) {
   // Keep the old searchable text, but do not mistake it for a successful
   // refresh on the next normal run. A successful extraction replaces the entry
   // above and clears this flag. Issues without any cache are retried naturally.
   if(previous){
    previous.refreshFailure={failedAt:new Date().toISOString(),message:error.message};
    await atomicJSON(manifestFile,manifest);
   }
   stats.failed++; failures.push({label:name,message:error.message});
   log('Failed '+name+': '+error.message);
  } finally { if(temporary) await fs.rm(temporary,{recursive:true,force:true}); }
 }
 // A current, successfully indexed dated link supersedes an unlisted URL
 // for the same weekly issue. Keep its JSON on disk for recovery, but stop
 // publishing it. Absent dates and failed replacements remain untouched.
 for(const [key,entry] of Object.entries(manifest.entries)){
  if(!discoveredKeys.has(key)&&currentDates.has(entry.date)){
   log('Retiring superseded PDF for '+entry.date+': '+entry.sourceUrl);
   delete manifest.entries[key];
  }
 }
 await atomicJSON(manifestFile,manifest);
 // Merge cached text, without opening or reprocessing old PDFs. Preserve older
 // issues when an archive page is temporarily incomplete or --limit is used.
 const issues=[],pages=[];
 for (const [key,entry] of Object.entries(manifest.entries)) {
  const data=await readJSON(path.join(cacheDir,'issues',key+'.json'),null);
  if (!validIssue(data)) throw Error('Cached issue is missing or invalid; rerun with --rebuild: '+entry.label);
  const sourceUrl=entry.sourceUrl;
  issues.push({...data.issue,file:sourceUrl,sourceUrl});
  pages.push(...data.pages.map(p=>({...p,file:sourceUrl,sourceUrl})));
 }
 issues.sort((a,b)=>a.date.localeCompare(b.date));
 pages.sort((a,b)=>a.date.localeCompare(b.date)||a.page-b.page);
 return {index:{issues,pages,source:DEFAULT_URL,updatedAt:new Date().toISOString()},stats,failures};
}

async function passwordPrompt() {
 if (!process.stdin.isTTY) throw Error('Set PIEDMONT_ARCHIVE_PASSWORD or run in an interactive terminal');
 const silent=new Writable({write(_chunk,_encoding,done){done();}});
 const rl=readline.createInterface({input:process.stdin,output:silent,terminal:true});
 process.stderr.write('Archive password: ');
 const password=await new Promise(resolve=>rl.question('',resolve));
 rl.close();process.stderr.write('\n');return password;
}

export async function discoverArchive(context, archiveUrl, password, {maxPages=100}={}) {
 const base=new URL(archiveUrl), queue=[base.href],visited=new Set(),found=new Map();
 const page=await context.newPage();
 try {
  while(queue.length) {
   if(visited.size>=maxPages) throw Error('Archive navigation limit reached; no partial discovery was published. Increase --max-pages.');
   const url=queue.shift();if(visited.has(url))continue;visited.add(url);
   const response=await page.goto(url,{waitUntil:'domcontentloaded',timeout:60000});
   const status=response?.status();
   if(status>=400 && ![401,403].includes(status))throw Error('Archive returned HTTP '+status+' at '+url);
   await page.waitForFunction(()=>document.querySelector('input[type="password"]') || [...document.querySelectorAll('a[href]')].some(a=>/\.pdf(?:[?#]|$)/i.test(a.href)),null,{timeout:15000}).catch(()=>{});
   const passwordInput=page.locator('input[type="password"]:visible').first();
   const hasPasswordForm=await passwordInput.count()>0;
   // A protected Wix page can return 401/403 while rendering its password
   // form. Authenticate that form before treating the status as access denied.
   if(status>=400 && !hasPasswordForm)throw Error('Archive returned HTTP '+status+' at '+url+' without a visible password form. Check Wix access restrictions and whether the page loads from the GitHub runner.');
   if(hasPasswordForm) {
    if(status>=400)console.log('Archive returned HTTP '+status+' with a password form; attempting login.');
    await passwordInput.fill(password);
    const form=passwordInput.locator('xpath=ancestor::form');
    const submit=form.locator('button[type="submit"],input[type="submit"]').first();
    const button=page.getByRole('button',{name:/^(go|submit|enter|log ?in|unlock|continue)$/i}).first();
    if(await submit.count())await submit.click();
    else if(await button.count())await button.click();
    else await passwordInput.press('Enter');
    await passwordInput.waitFor({state:'hidden',timeout:20000}).catch(()=>{throw Error('Archive password was not accepted, or the login form needs a site-specific selector');});
    await page.waitForLoadState('domcontentloaded');
   }
   let stable=0,previous='',rounds=0;const yearControls=new Set();
   while(stable<5 && rounds++<100) {
    for(const frame of page.frames()) {
     let links=[];
     try { links=(await frame.locator('a[href],iframe[src],embed[src],object[data]').evaluateAll(archiveElements)).map(normalizeArchiveElement); } catch { continue; }
     for(const link of links) {
      let absolute;try{absolute=new URL(link.url,frame.url()||url);}catch{continue;}
      if(!['https:','http:'].includes(absolute.protocol))continue;
      if(/\.pdf$/i.test(absolute.pathname)) {
       const item={url:absolute.href,label:link.label,...(link.date?{date:link.date}:{})};
       const merged=uniqueLinks([...(found.has(pdfIdentity(item.url))?[found.get(pdfIdentity(item.url))]:[]),item]);
       found.set(pdfIdentity(item.url),merged[0]);
      } else if(absolute.origin===base.origin && (absolute.pathname===base.pathname || absolute.pathname.startsWith(base.pathname+'/') || absolute.pathname.startsWith(base.pathname+'-'))) {
       absolute.hash='';if(!visited.has(absolute.href)&&!queue.includes(absolute.href))queue.push(absolute.href);
      }
     }
    }
    // Visit common archive year dropdowns, tabs and accordion buttons.
    // Collect links BEFORE changing a control, then allow the new view to load.
    let changed=false;
    const selects=page.locator('select');
    for(let i=0;i<await selects.count()&&!changed;i++) {
     const select=selects.nth(i);if(!await select.isVisible())continue;
     const options=await select.locator('option').evaluateAll(nodes=>nodes.map(n=>({value:n.value,text:n.textContent.trim()})));
     for(const option of options) {
      const key='select:'+i+':'+option.value;
      if(/^(?:19|20)\d{2}$/.test(option.text)&&!yearControls.has(key)) {
       yearControls.add(key);await select.selectOption(option.value);changed=true;break;
      }
     }
    }
    const years=page.getByRole('button',{name:/^(?:archive\s*)?(?:19|20)\d{2}(?:\s*(?:issues|archive))?$/i}).or(page.getByRole('tab',{name:/^(?:19|20)\d{2}$/}));
    for(let i=0;i<await years.count()&&!changed;i++) {
     const year=years.nth(i),text=(await year.innerText()).trim(),key='year:'+text;
     if(!yearControls.has(key)&&await year.isVisible()&&await year.isEnabled()) {
      yearControls.add(key);await year.click();changed=true;
     }
    }
    const next=page.getByRole('button',{name:/^(load more(?: issues)?|show more(?: issues)?|next(?: page)?|older(?: posts| issues)?)$/i}).first();
    if(!changed&&await next.count() && await next.isVisible() && await next.isEnabled()) {
     await next.click();changed=true;
    }
    if(changed){stable=0;previous='';}
    await page.evaluate(()=>window.scrollTo(0,document.body.scrollHeight));
    await page.waitForTimeout(700);
    const signature=await page.evaluate(()=>location.href+'|'+document.body.scrollHeight+'|'+[...document.querySelectorAll('a[href]')].map(a=>a.href).join('\n'));
    stable=signature===previous?stable+1:0;previous=signature;
   }
   if(rounds>=100)throw Error('Archive loading did not settle; discovery was stopped without publishing a partial result');
  }
 } finally { await page.close(); }
 if(!found.size)throw Error('No PDF links found after login. The archive may require different selectors; use --links with an explicit link list.');
 return [...found.values()];
}

export async function makeExtractor(cacheDir,{parser='swift',python,run=execute}={}) {
 if(!['swift','python'].includes(parser))throw Error('parser must be swift or python');
 if(parser==='python'){
  let interpreter=python||process.env.PDF_PYTHON;
  if(!interpreter){
   const local=path.join(ROOT,'.venv',process.platform==='win32'?'Scripts/python.exe':'bin/python');
   try{await fs.access(local);interpreter=local;}catch{interpreter=process.platform==='win32'?'python':'python3';}
  }
  try{await run(interpreter,['-c','import pdfplumber'],{maxBuffer:1024*1024});}
  catch(error){throw Error('Python parser is unavailable. Install requirements-python.txt in a virtual environment and select it with --python PATH.\n'+(error.stderr||error.message).trim().slice(-1500));}
  return async ({input,temporary,url,date})=>{
   const output=path.join(temporary,'issue.json');
   try{await run(interpreter,[path.join(ROOT,'scripts/index-pdfs.py'),'--extract-one',input,output,url,date||'-'],{maxBuffer:32*1024*1024});}
   catch(error){throw Error((error.stderr||error.message).trim().slice(-1500));}
   return readJSON(output,null);
  };
 }

 const source=path.join(ROOT,'scripts/index-pdfs.swift'),binary=path.join(cacheDir,'pdf-indexer');
 let ready=false;
 return async ({input,temporary,url,date})=>{
  if(!ready) {
   const sourceInfo=await fs.stat(source),binaryInfo=await fs.stat(binary).catch(()=>null);
   if(!binaryInfo||binaryInfo.mtimeMs<sourceInfo.mtimeMs) {
    const compileCache=path.join(cacheDir,'swift-cache');await fs.mkdir(compileCache,{recursive:true});
    try {await execute('swiftc',['-module-cache-path',compileCache,source,'-o',binary],{env:{...process.env,CLANG_MODULE_CACHE_PATH:compileCache},maxBuffer:4*1024*1024});}
    catch(error) {throw Error('Swift/PDFKit compilation failed:\n'+(error.stderr||error.message).trim().slice(-4000));}
   }
   ready=true;
  }
  const output=path.join(temporary,'issue.json');
  try{await execute(binary,['--extract-one',input,output,url,date||'-'],{maxBuffer:32*1024*1024});}
  catch(error){const lines=(error.stderr||'PDF extraction failed').trim().split('\n');throw Error((lines.findLast(line=>line.startsWith('Extraction failed:'))||lines.filter(line=>!line.includes('attributedStringScaled')).slice(-2).join(' ')).slice(-600));}
  return readJSON(output,null);
 };
}

export async function writeSearchSite(directory,index) {
 return publishIndexes(index,{outputDir:directory});
}

async function main() {
 const args=process.argv.slice(2),options={cacheDir:path.join(ROOT,'cache'),outputDir:OUTPUT_DIR,archiveUrl:DEFAULT_URL,maxPages:100,limit:Infinity,rebuild:false,headed:true,discoverOnly:false,parser:'swift',downloadTimeoutMs:10000,downloadRetries:2};
 for(let i=0;i<args.length;i++) {
  const arg=args[i];
  if(arg==='--help'){console.log('Usage: node scripts/index-archive.mjs [--rebuild | --rebuild-recent N] [--discover-only] [--limit N] [--headed|--headless] [--browser-channel chrome] [--parser swift|python] [--python PATH] [--links FILE] [--cache-dir DIR] [--output-dir DIR] [--max-pages N] [--download-timeout-ms 10000] [--retries 2]\nSet PIEDMONT_ARCHIVE_PASSWORD or enter it at the hidden prompt. PDFs are indexed once per source URL path; --rebuild refreshes all discovered issues; --rebuild-recent N refreshes the newest N dated PDFs plus normal incremental indexing. Output defaults to output/. Browser runs headed by default; --headless requires a site that allows headless access.');return;}
  if(arg==='--discover-only'){options.discoverOnly=true;continue;}
  if(arg==='--rebuild'){options.rebuild=true;continue;}if(arg==='--headed'){options.headed=true;continue;}if(arg==='--headless'){options.headed=false;continue;}
  const key={'--rebuild-recent':'rebuildRecent','--links':'links','--cache-dir':'cacheDir','--output-dir':'outputDir','--archive-url':'archiveUrl','--max-pages':'maxPages','--limit':'limit','--browser-channel':'browserChannel','--parser':'parser','--python':'python','--download-timeout-ms':'downloadTimeoutMs','--retries':'downloadRetries'}[arg];
  if(!key||!args[i+1])throw Error('Unknown or incomplete option: '+arg);
  const value=args[++i];options[key]=['rebuildRecent','maxPages','limit','downloadTimeoutMs','downloadRetries'].includes(key)?Number(value):value;
 }
 if(options.rebuildRecent!==undefined&&(!Number.isSafeInteger(options.rebuildRecent)||options.rebuildRecent<1))throw Error('--rebuild-recent must be a positive integer');
 if(options.rebuild&&options.rebuildRecent)throw Error('Use either --rebuild or --rebuild-recent, not both');
 if(!['swift','python'].includes(options.parser))throw Error('--parser must be swift or python');
 for(const key of ['limit','maxPages','downloadTimeoutMs'])if(!(options[key]>0)||(!Number.isInteger(options[key])&&options[key]!==Infinity))throw Error(key+' must be a positive integer');
 if(!Number.isInteger(options.downloadRetries)||options.downloadRetries<0)throw Error('retries must be a nonnegative integer');
 options.cacheDir=path.resolve(options.cacheDir);options.outputDir=path.resolve(options.outputDir);
 // An external index must not overwrite the existing sample archive.
 if(options.outputDir===ROOT)throw Error('Use a separate --output-dir such as output');
 let browser,context;
 await fs.mkdir(options.cacheDir,{recursive:true});
 // Exclusive lock prevents two weekly jobs from overwriting each other's cache.
 const lock=path.join(options.cacheDir,'indexer.lock');
 let handle;try{handle=await fs.open(lock,'wx',0o600);}catch(error){if(error.code==='EEXIST')throw Error('Another indexer is running, or a stale indexer.lock exists in the cache directory');throw error;}
 try {
  await handle.writeFile(JSON.stringify({pid:process.pid,startedAt:new Date().toISOString()}));
  let links,download;
  if(options.links) {
   links=await readJSON(path.resolve(options.links),null);
   if(!Array.isArray(links)||!links.length)throw Error('--links must contain a nonempty JSON array of PDF URLs or {url,label,date} records');
   download=async (url,{timeoutMs})=>{const response=await fetch(url,{signal:AbortSignal.timeout(timeoutMs)});if(!response.ok)throw Error('PDF download returned HTTP '+response.status);return {body:Buffer.from(await response.arrayBuffer()),etag:response.headers.get('etag')};};
  } else {
   let chromium;try{({chromium}=await import('playwright'));}catch{throw Error('Install browser support first: npm install && npx playwright install chromium');}
   const password=process.env.PIEDMONT_ARCHIVE_PASSWORD || await passwordPrompt();
   console.log('Launching '+(options.browserChannel||'Playwright Chromium')+' in '+(options.headed?'headed':'headless')+' mode…');
   browser=await chromium.launch({headless:!options.headed,...(options.browserChannel?{channel:options.browserChannel}:{})});context=await browser.newContext();
   console.log('Opening the archive and collecting PDF links…');
   links=await discoverArchive(context,options.archiveUrl,password,{maxPages:options.maxPages});
   download=async (url,{timeoutMs})=>{const response=await context.request.get(url,{timeout:timeoutMs});try{if(!response.ok())throw Error('PDF download returned HTTP '+response.status());return {body:await response.body(),etag:response.headers()['etag']};}finally{await response.dispose();}};
  }
  // Do not store passwords or browser cookies in the discovery manifest.
  await atomicJSON(path.join(options.cacheDir,'discovered-links.json'),links);
  if(options.discoverOnly){
   const weekly=uniqueLinks(links).filter(isWeeklyIssue);
   console.log('Discovered '+weekly.length+' weekly PDF links; no PDFs downloaded or cached issues changed.');
   const dates=weekly.map(link=>link.date||guessDate(link.label||'')).filter(Boolean).sort();
   if(dates.length)console.log('Dated link range: '+dates[0]+' through '+dates.at(-1));
   for(const link of weekly.slice(0,5))console.log((link.date||link.label||'(date from PDF)')+' → '+link.url);
   console.log('Full link list: '+path.join(options.cacheDir,'discovered-links.json'));
   return;
  }
  const result=await syncIssues({...options,links,download,extract:await makeExtractor(options.cacheDir,{parser:options.parser,python:options.python})});
  result.index.source=options.archiveUrl;
  if(!result.index.issues.length)throw Error('No issues were indexed; the existing search site was left untouched');
  await writeSearchSite(options.outputDir,result.index);
  console.log(JSON.stringify(result.stats));console.log('Search site: '+options.outputDir);
  if(result.failures.length)process.exitCode=1;
 } finally {
  await browser?.close();await handle.close();await fs.unlink(lock);
 }
}
if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(error=>{console.error('Archive indexing failed: '+error.message);process.exitCode=1;});
