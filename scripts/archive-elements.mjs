// This function is serialized by Playwright and runs in the page/frame. Keep all
// browser-side helpers inside it so it has no dependency on Node/module scope.
export function archiveElements(nodes){
 const selector='a[href],iframe[src],embed[src],object[data]';
 const urlOf=node=>node.href||node.src||node.data||'';
 // Wix often places the date and button in adjacent elements with no literal
 // whitespace. Separate their text so a date does not become "2026Read".
 const textOf=node=>(node.nodeType===3?node.textContent:Array.from(node.childNodes||[]).map(textOf).join(' ')).replace(/\s+/g,' ').trim();
 const isPDF=url=>/\.pdf(?:[?#]|$)/i.test(url);
 return nodes.map(node=>{
  const url=urlOf(node);
  const parts=[textOf(node),node.getAttribute('aria-label'),node.getAttribute('title'),...Array.from(node.querySelectorAll('img[alt]')).map(image=>image.getAttribute('alt'))].filter(Boolean);
  const unique=parts.filter((text,index)=>parts.findIndex(other=>other.toLowerCase()===text.toLowerCase())===index);
  const label=unique.join(' ').trim();
  const dateHints=[],contexts=[];
  if(isPDF(url)){
   for(let parent=node,depth=0;parent&&depth<6;parent=parent.parentElement,depth++){
    // Stop before a container encompassing different issues. A sibling's date
    // must never be assigned to every generic "Read PDF" link on the page.
    const urls=new Set(Array.from(parent.querySelectorAll(selector)).map(urlOf).filter(isPDF));
    if(urls.size>1)break;
    const direct=parent.getAttribute('datetime')||parent.getAttribute('data-date');
    if(direct)dateHints.push(direct);
    for(const time of parent.querySelectorAll('time[datetime]'))dateHints.push(time.getAttribute('datetime'));
    const context=textOf(parent);if(context)contexts.push(context.slice(0,2000));
   }
  }
  return {url,label,dateHints,contexts};
 });
}
