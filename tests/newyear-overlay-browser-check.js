const results=[];
function check(ok,label,detail){if(!ok)throw Error(label+': '+JSON.stringify(detail));results.push({check:label,pass:true,detail});}
const iframe=document.getElementById('card'),w=iframe.contentWindow,d=w.document,card=w.newYearCard;
check(card?.state.ready&&d.getElementById('fallback').hidden,'transparent 3D card initializes');
check(d.querySelectorAll('button').length===1&&d.getElementById('collect').textContent==='收下祝福','only card and one collection button; no page controls');
check(w.getComputedStyle(d.documentElement).backgroundColor==='rgba(0, 0, 0, 0)'&&w.getComputedStyle(d.body).backgroundColor==='rgba(0, 0, 0, 0)','both document layers are transparent');
check(!d.querySelector('header,footer,nav,h1,.intro,.story,.actions'),'page header, instructions and extra actions removed');
const r=d.getElementById('collect').getBoundingClientRect();
check(r.left>=0&&r.right<=341&&r.top>0&&r.bottom<=530&&r.height>=47.5&&d.documentElement.scrollWidth===340&&d.documentElement.scrollHeight===530,'bounded overlay layout keeps collection button visible without scrolling',{button:r.toJSON()});
card.render();check(card.renderer.info.render.calls>0&&card.renderer.info.render.triangles>10000,'original 3D card still renders',card.renderer.info.render);
check(card.renderer.info.programs.every(p=>!p.diagnostics||p.diagnostics.runnable!==false),'foil/metal shaders compile');
// Stop the current rAF explicitly before installing a deterministic review clock.
Object.defineProperty(d,'hidden',{configurable:true,get:()=>true});
d.dispatchEvent(new w.Event('visibilitychange'));let next=null,id=0,clock=w.performance.now();
w.requestAnimationFrame=fn=>{next=fn;return ++id;};w.cancelAnimationFrame=()=>{next=null;};
Object.defineProperty(d,'hidden',{configurable:true,get:()=>false});d.dispatchEvent(new w.Event('visibilitychange'));
function tick(ms){const render=card.renderer.render;card.renderer.render=()=>{};try{for(let i=0;i<Math.ceil(ms/(1000/60));i++){const fn=next;next=null;if(!fn)break;clock+=1000/60;fn(clock);}}finally{card.renderer.render=render;}}
const stage=d.getElementById('stage'),box=stage.getBoundingClientRect(),capture=stage.setPointerCapture;stage.setPointerCapture=()=>{};
for(const [type,x] of [['pointerdown',.3],['pointermove',.85],['pointerup',.85]])stage.dispatchEvent(new w.PointerEvent(type,{pointerId:77,pointerType:'touch',button:0,clientX:box.left+box.width*x,clientY:box.top+box.height*.5,bubbles:true}));
stage.setPointerCapture=capture;tick(1200);
check(!card.state.flipped&&card.rotation.y>0&&card.scene.children.find(g=>g.isGroup).children[0].rotation.y>0,'touch drag rotates the card without a flip button',{target:card.rotation,actual:card.scene.children.find(g=>g.isGroup).children[0].rotation.toArray(),hidden:d.hidden,scheduled:!!next});
stage.setPointerCapture=()=>{};
for(const type of ['pointerdown','pointerup'])stage.dispatchEvent(new w.PointerEvent(type,{pointerId:78,pointerType:'touch',button:0,clientX:box.left+box.width*.5,clientY:box.top+box.height*.5,bubbles:true}));
stage.setPointerCapture=capture;tick(1600);
check(card.state.flipped&&Math.abs(card.rotation.flip-Math.PI)<.015,'tap on card flips to the blessing reverse');
card.flip();stage.dispatchEvent(new w.Event('blur'));tick(1600);card.render();
// Composite actual WebGL + DOM over a checkerboard only in the review image.
const clone=d.documentElement.cloneNode(true);clone.querySelectorAll('script').forEach(e=>e.remove());
clone.querySelectorAll('canvas').forEach(e=>{const src=d.getElementById(e.id),im=d.createElement('img');im.src=src.toDataURL();im.style.cssText='width:100%;height:100%;display:block';e.replaceWith(im);});
const svg='<svg xmlns="http://www.w3.org/2000/svg" width="340" height="530"><foreignObject width="100%" height="100%">'+new XMLSerializer().serializeToString(clone)+'</foreignObject></svg>';
const image=new Image();image.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg);await new Promise((ok,no)=>{image.onload=ok;image.onerror=no;});
const output=document.createElement('canvas');output.width=340;output.height=530;const ctx=output.getContext('2d');
for(let y=0;y<530;y+=14)for(let x=0;x<340;x+=14){ctx.fillStyle=(Math.floor(x/14)+Math.floor(y/14))%2?'#f8f9fa':'#e6e9ed';ctx.fillRect(x,y,14,14);}ctx.drawImage(image,0,0);
await fetch('/preview.png',{method:'POST',body:await new Promise(ok=>output.toBlob(ok,'image/png'))});
let events=[];w.GreetingNative={collect:()=>events.push('save'),animationFinished:()=>events.push('finish')};
d.getElementById('collect').click();d.getElementById('collect').click();
check(events.join(',')==='save'&&!d.body.classList.contains('departing'),'collection waits for native save and prevents duplicate clicks');
w.greeting.failed();check(!d.getElementById('collect').disabled&&!d.body.classList.contains('departing'),'save failure keeps overlay visible for retry');
w.greeting.configure(true);check(d.querySelectorAll('button').length===1&&d.getElementById('collect').textContent==='收下祝福','replay is the same card-only overlay, not a return page');
w.greeting.collected();await new Promise(ok=>setTimeout(ok,850));
check(d.body.classList.contains('departing')&&events.includes('finish'),'scale/fade completes before native finish callback');
return results;
