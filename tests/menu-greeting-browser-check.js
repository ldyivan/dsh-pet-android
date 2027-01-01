const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const results = [];
const check = (condition, label, detail) => { if (!condition) throw Error(label + ': ' + JSON.stringify(detail)); results.push({pass:true,check:label,detail}); };
const frame = document.getElementById('card');
await new Promise(resolve => { frame.onload=resolve; frame.src='newyear/index.html?check='+Date.now(); });
const w = frame.contentWindow, d = w.document, card = w.newYearCard;
// The Operit browser surface is hidden (0x0 host viewport). Drive the actual
// rAF callback with a deterministic clock; render real WebGL at the inspected endpoints.
d.dispatchEvent(new w.Event('visibilitychange'));
let nextFrame=null, frameId=0, clock=w.performance.now();
w.requestAnimationFrame=callback=>{nextFrame=callback;return ++frameId;};
w.cancelAnimationFrame=()=>{nextFrame=null;};
Object.defineProperty(d,'hidden',{configurable:true,get:()=>false});
d.dispatchEvent(new w.Event('visibilitychange'));
function tick(ms) {
 const render=card.renderer.render;
 card.renderer.render=()=>{};
 try { for(let n=0;n<Math.ceil(ms/(1000/60));n++){const callback=nextFrame;nextFrame=null;if(!callback)break;clock+=1000/60;callback(clock);} }
 finally {card.renderer.render=render;}
}
tick(100);
check(card && card.state.ready && d.getElementById('fallback').hidden, 'offline 3D greeting initializes');
card.render();
check(card.renderer.info.render.triangles > 10000 && card.renderer.info.render.calls > 0, 'card geometry rendered', card.renderer.info.render);
check(card.renderer.info.programs.every(p => !p.diagnostics || p.diagnostics.runnable !== false), 'all foil/metal shaders compile');
check(d.documentElement.scrollWidth === 390 && d.documentElement.scrollHeight === 844, 'mobile layout fits without overflow');
check(['collect','flip','celebrate','motion'].every(id => { const r=d.getElementById(id).getBoundingClientRect(); return r.left>=0 && r.right<=391 && r.top>=0 && r.bottom<=844 && r.height>=43.5; }), 'all controls remain visible and touch sized');
check(w.performance.getEntriesByType('resource').every(r => r.name.startsWith('http://127.0.0.1:8787/') || r.name.startsWith('data:')), 'no third-party or runtime network dependencies');
d.getElementById('motion').click(); tick(300);
const time = card.state.time; tick(100);
check(card.state.paused && card.state.time === time, 'pause stops automatic motion');
const stage = d.getElementById('stage'), before = card.rotation.y;
stage.dispatchEvent(new w.KeyboardEvent('keydown', {key:'ArrowRight',bubbles:true})); tick(1200);
check(card.rotation.y > before+.08 && card.scene.children.find(g=>g.isGroup).children[0].rotation.y > before+.07, 'keyboard rotates the 3D card');
const r=stage.getBoundingClientRect();
// Synthetic PointerEvents cannot acquire a real browser pointer capture.
const capturePointer=stage.setPointerCapture;stage.setPointerCapture=()=>{};
for (const [type,x] of [['pointerdown',.3],['pointermove',.8],['pointerup',.8]]) stage.dispatchEvent(new w.PointerEvent(type,{pointerId:42,pointerType:'touch',button:0,clientX:r.left+r.width*x,clientY:r.top+r.height*.5,bubbles:true}));
stage.setPointerCapture=capturePointer;
tick(1200);
check(!card.state.flipped && card.rotation.y > 0, 'touch drag rotates without accidental flip',card.rotation);
d.getElementById('flip').click(); tick(1700);
check(card.state.flipped && Math.abs(card.rotation.flip-Math.PI)<.015, 'flip reveals physical reverse side',card.rotation);
d.getElementById('flip').click(); stage.dispatchEvent(new w.Event('blur')); tick(1700);
// Capture the actual WebGL frame and DOM for visual review on a host without screenshot support.
card.render();
const clone=d.documentElement.cloneNode(true); clone.querySelectorAll('script').forEach(e=>e.remove());
clone.querySelectorAll('canvas').forEach(e=>{ const src=d.getElementById(e.id), im=d.createElement('img'); im.src=src.toDataURL(); im.id=e.id; im.className=e.className; if(e.id==='scene')im.style.cssText='width:100%;height:100%;display:block'; e.replaceWith(im); });
clone.querySelector('style').textContent+='body:before{display:none}.toast{display:none}';
const svg='<svg xmlns="http://www.w3.org/2000/svg" width="390" height="844"><foreignObject width="100%" height="100%">'+new XMLSerializer().serializeToString(clone)+'</foreignObject></svg>';
const image=new Image(); image.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg); await new Promise((ok,no)=>{image.onload=ok;image.onerror=no;});
const capture=document.createElement('canvas');capture.width=390;capture.height=844;capture.getContext('2d').drawImage(image,0,0);
const png=await new Promise(ok=>capture.toBlob(ok,'image/png'));await fetch('/review.png',{method:'POST',body:png});
let nativeCalls=[]; w.GreetingNative={collect:()=>nativeCalls.push('save'),animationFinished:()=>nativeCalls.push('finished')};
d.getElementById('collect').click();
check(nativeCalls.join(',')==='save' && !d.body.classList.contains('departing'), 'collect waits for native persistence before departure');
w.greeting.failed();check(!d.getElementById('collect').disabled, 'save failure keeps card usable');
w.greeting.configure(true);check(d.getElementById('collect').textContent==='返回设置', 'saved card replay has a return action');
w.greeting.collected();await delay(900);
check(d.body.classList.contains('departing') && nativeCalls.includes('finished'), 'saved card scales/fades then signals completion');

const m=document.getElementById('menu').contentWindow;
const children=Array.from({length:26},(_,i)=>({label:'分类 '+i,children:[{label:'动作一',action:'one'},{label:'动作二',action:'two'},{label:'动作三',action:'three'}]}));
const menu=m.mountMenu({tree:[{label:'动作',children},...Array.from({length:12},(_,i)=>({label:'功能 '+i,action:'other'}))],x:4,y:100,onAction(){},clamp:{x:0,y:0,w:360,h:800}});
menu.el.querySelector('.dsh-pet-menu-branch').click();
let visible=[...menu.el.querySelectorAll('.dsh-pet-menu-column')].filter(e=>e.style.display!=='none');
const second=visible[1]; second.querySelector('.dsh-pet-menu-branch').click();
const verify = label => {
 const open=[...menu.el.querySelectorAll('.dsh-pet-menu-column')].filter(e=>e.style.display!=='none');
 const child=open[2], anchor=second.querySelectorAll('.dsh-pet-menu-branch')[label==='after scroll'?12:0];
 const box=child.getBoundingClientRect(), a=anchor.getBoundingClientRect();
 const expected=Math.max(4,Math.min(a.top,800-4-child.offsetHeight));
 check(open.length===3 && Math.abs(box.top-expected)<1.5 && box.bottom<=800 && box.left>=0 && box.right<=360, 'third-level menu stays beside selected second-level item: '+label, {anchorTop:a.top,top:box.top,expected});
};
verify('initial'); second.scrollTop=290; second.querySelectorAll('.dsh-pet-menu-branch')[12].click(); verify('after scroll');
menu.close();check(!m.document.querySelector('.dsh-pet-menu'), 'menu closes and unmounts');
return results;
