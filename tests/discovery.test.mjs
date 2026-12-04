import test from 'node:test';import assert from 'node:assert/strict';import {parseHTML} from 'linkedom';
import {archiveElements} from '../scripts/archive-elements.mjs';
import {normalizeArchiveElement,discoverArchive,guessDate,isWeeklyIssue,uniqueLinks} from '../scripts/index-archive.mjs';
import {ARCHIVE_URL} from '../scripts/paths.mjs';
const A='https://www.piedmont-post.com/_files/ugd/current.pdf',B='https://www.piedmont-post.com/_files/ugd/previous.pdf';
function collect(html){
 const {document}=parseHTML(html);
 return archiveElements([...document.querySelectorAll('a[href],iframe[src],embed[src],object[data]')]).map(normalizeArchiveElement);
}
test('issues source defaults to the new page',()=>{assert.equal(ARCHIVE_URL,process.env.PIEDMONT_ARCHIVE_URL||'https://www.piedmont-post.com/issues');});
test('reads date-labelled links, cards, table rows, datetime attributes and image alt labels',()=>{
 const links=collect(`<main>
  <a href="${A}">December 2, 2026</a>
  <article><h3>Nov. 25,2026</h3><a href="${B}" aria-label="Read issue">Read issue</a></article>
  <table><tr><td>November 18th, 2026</td><td><a href="https://example.org/table.pdf">PDF</a></td></tr></table>
  <article><time datetime="2026-11-11T12:00:00Z">Latest issue</time><a href="https://example.org/time.pdf">Open</a></article>
  <a href="https://example.org/image.pdf"><img alt="November 4, 2026"></a>
 </main>`);
 assert.deepEqual(links.map(link=>link.date),['2026-12-02','2026-11-25','2026-11-18','2026-11-11','2026-11-04']);
 assert(links.every(isWeeklyIssue));assert.equal(links[1].label,'Read issue');
});
test('does not borrow another PDF date or accept a parade program as an issue',()=>{
 const links=collect(`<main><h2>December 2, 2026</h2><a href="${A}">Read PDF</a><a href="${B}">Read PDF</a>
 <article><h3>November 25, 2026</h3><a href="https://example.org/program.pdf">Parade Program</a></article></main>`);
 assert.equal(links[0].date,undefined);assert.equal(links[1].date,undefined);assert.equal(links[2].date,undefined);assert.equal(isWeeklyIssue(links[2]),false);
 assert.equal(normalizeArchiveElement({url:A,label:'Read issue',contexts:['December 2, 2026 and November 25, 2026']}).date,undefined);
});
test('abbreviated dates validate the calendar and duplicate thumbnails do not erase dated metadata',()=>{
 assert.equal(guessDate('Sept. 4, 2024'),'2024-09-04');assert.equal(guessDate('Dec 2nd,2026'),'2026-12-02');assert.equal(guessDate('Feb 30,2026'),null);
 const links=uniqueLinks([{url:A,label:'Read PDF'},{url:A,label:'Read PDF',date:'2026-12-02'},{url:A,label:''}]);
 assert.equal(links.length,1);assert.equal(links[0].date,'2026-12-02');assert.equal(isWeeklyIssue({label:'Download PDF'}),true);
});

// Exercise the discovery loop without network/browser dependencies. HTML is a
// representative fixture, not a claim that the live Wix page was fetched here.
function browserFixture({status=200,passwordGate=false,rejectPassword=false}={}){
 let document=parseHTML(`<article><h3>December 2, 2026</h3><a href="${A}">Read issue</a></article>`).document;
 let advanced=false,closed=false,authenticated=false;
 const empty={first(){return this;},or(){return this;},async count(){return 0;}};
 const submit={first(){return this;},async count(){return 1;},async click(){authenticated=!rejectPassword;}};
 const passwordInput={
  first(){return this;},async count(){return passwordGate&&!authenticated?1:0;},
  async fill(value){assert.equal(value,'fixture-password');},
  locator(){return {locator:()=>submit};},
  async waitFor(){if(!authenticated)throw Error('Password form remains visible');}
 };
 const more={first(){return this;},or(){return this;},async count(){return advanced?0:1;},async isVisible(){return true;},async isEnabled(){return true;},async click(){advanced=true;document=parseHTML(`<article><h3>November 25, 2026</h3><a href="${B}">Read issue</a></article>`).document;}};
 const page={
  async goto(){return {status:()=>status};},async waitForFunction(){},async waitForTimeout(){},async waitForLoadState(){},async evaluate(){return 'stable';},async close(){closed=true;},
  url(){return 'https://www.piedmont-post.com/issues';},frames(){return [this];},
  locator(selector){
   if(selector==='input[type="password"]:visible')return passwordInput;
   if(selector==='a[href],iframe[src],embed[src],object[data]')return {evaluateAll:async fn=>{assert(!passwordGate||authenticated);return fn([...document.querySelectorAll(selector)]);}};
   return empty;
  },
  getByRole(role,options){return role==='button'&&options.name.test('Show more issues')?more:empty;}
 };
 return {context:{newPage:async()=>page},closed:()=>closed};
}
test('discovery collects cards before Show more issues replaces the visible list',async()=>{
 const f=browserFixture(),links=await discoverArchive(f.context,'https://www.piedmont-post.com/issues','fixture-password');
 assert.deepEqual(links.map(link=>[link.url,link.date]),[[A,'2026-12-02'],[B,'2026-11-25']]);assert(f.closed());
});
test('HTTP 401/403 password gates are authenticated before collecting issues',async()=>{
 for(const status of [401,403]){
  const f=browserFixture({status,passwordGate:true});
  const links=await discoverArchive(f.context,'https://www.piedmont-post.com/issues','fixture-password');
  assert.equal(links.length,2);assert(f.closed());
 }
});
test('HTTP 403 without a password form and other HTTP errors still fail discovery',async()=>{
 for(const options of [{status:403},{status:404,passwordGate:true}]){
  const f=browserFixture(options);
  await assert.rejects(discoverArchive(f.context,'https://www.piedmont-post.com/issues','fixture-password'),new RegExp('Archive returned HTTP '+options.status));
  assert(f.closed());
 }
});
test('a rejected password on an HTTP 403 gate still fails discovery',async()=>{
 const f=browserFixture({status:403,passwordGate:true,rejectPassword:true});
 await assert.rejects(discoverArchive(f.context,'https://www.piedmont-post.com/issues','fixture-password'),/password was not accepted/);
 assert(f.closed());
});
