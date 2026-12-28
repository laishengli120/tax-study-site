const inkTools = {
  pen:['钢笔','pen-tool'], ball:['圆珠笔','pen'], marker:['荧光笔','highlighter'],
  eraser:['橡皮擦','eraser'], lasso:['套索','lasso'], note:['文字便签','sticky-note'],
  underline:['下划线','underline'], line:['直线','minus'], rect:['矩形','square'], ellipse:['椭圆','circle']
};
const READER_NOTE_ICONS = {pinSmall:readerIcons['sticky-note']};
const READER_LIGHT_COLOR_NAMES = ['黄色','绿色','蓝色','粉色','紫色'];
const inkColors = ['#ce2c31','#1c2024','#0d74ce','#008573','#8145b5'];
const READER_NOTE_COLORS = {
  marker:['#ffe629','#30a46c','#0090ff','#d6409f','#8e4ec6'],
  note:['#fff394','#d6f1df','#d5efff','#fbdcef','#f2e2fc']
};
const READER_NOTE_SIZES = {marker:[.012,.018,.028]};
for (const t of ['pen','ball','line','rect','ellipse','underline']) {
  READER_NOTE_COLORS[t] = inkColors;
  READER_NOTE_SIZES[t] = [.0015,.0028,.005];
}

function saveBrush() {
  Object.assign(readerPrefs,{tool:R.noteTool,colors:R.noteColors,sizes:R.noteSizes,opacity:R.opacity});
  persistNow();
}
function readerNoteBarHTML() {
  const t = R.noteTool;
  const toolButtons = Object.entries(inkTools).map(([id,[label,icon]])=>
    readerButton('note-tool',label,icon,'',`data-tool="${id}" aria-pressed="${id===t}"`)).join('');
  const colors = (READER_NOTE_COLORS[t] || []).map((c,i)=>
    `<button aria-label="${(READER_NOTE_COLORS[t]===inkColors?['红色','黑色','蓝色','青色','紫色']:READER_LIGHT_COLOR_NAMES)[i]}" class="rn-swatch ${c===readerNoteCurrentColor()?'active':''}" data-action="reader-note-color" data-c="${c}" style="--sc:${c}"></button>`);
  let opts = '';
  if (READER_NOTE_SIZES[t]) {
    opts = ['细','中','粗'].map((s,i)=>`<button class="r-btn" aria-label="${s}" data-action="reader-note-size" data-i="${i}" aria-pressed="${readerNoteCurrentSizeIndex()===i}"><span class="rn-size-dot" style="width:${4+i*4}px;height:${4+i*4}px"></span></button>`).join('')+
      `<label>不透明度<input id="inkOpacity" type="range" min="5" max="100" value="${100*(R.opacity[t]??(t==='marker'?.36:1))}"></label>`;
  }
  if (t==='eraser') opts = `<button class="r-btn" data-action="reader-erase-type">${readerPrefs.partial?'局部擦除':'整笔擦除'}</button>`;
  if (R.selection) opts = readerButton('lasso-minus','缩小选区','minus')+readerButton('lasso-plus','放大选区','plus')+readerButton('lasso-delete','删除选区','trash-2');
  return `<div class="rn-tools">${toolButtons}</div>
    <span class="rn-sep"></span><div class="brush-quick">${t==='lasso'||t==='eraser'?opts:colors.slice(0,3).join('')}</div>
    <details class="brush-picker"><summary aria-label="笔刷设置">${readerIcons['sliders-horizontal']}</summary><div class="brush-settings">
      <strong>${inkTools[t][0]}</strong><div>${colors.join('')}</div>${t==='lasso'||t==='eraser'?'':'<div>'+opts+'</div>'}
      <button class="r-btn" data-action="reader-finger" aria-pressed="${!!readerPrefs.finger}">手指书写</button></div>
    </details><div class="rn-history">${readerButton('note-undo','撤销','undo-2','',R.noteUndo.length?'':'disabled')}
    ${readerButton('note-redo','重做','redo-2','',R.noteRedo.length?'':'disabled')}
    ${readerButton('notes-toggle','结束批注','check')}</div>`;
}

// pts 使用 PDF.js 单位视口的宽高比例，笔宽以页面宽度为单位。
function drawReaderInkStroke(ctx,a,w,h,opts) {
  const p = a.pts, n = p.length, lw = w*a.w;
  ctx.save();
  ctx.strokeStyle = ctx.fillStyle = a.c;
  ctx.globalAlpha = (a.alpha ?? (a.tool==='marker'?.36:1))*(opts?.alphaMul??1);
  ctx.lineWidth = lw;
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.beginPath();
  let x = p[0]*w, y = p[1]*h;
  if (a.widths || n===2) {
    // 同方向的圆与梯形一次填充，交叠处保持相同透明度。
    let rad = lw*(a.widths?.[0]??1)/2;
    ctx.arc(x,y,rad,0,Math.PI*2);
    for (let i=2;i<n;i+=2) {
      const u=p[i]*w, v=p[i+1]*h;
      const len=Math.hypot(u-x,v-y);
      if (!len) continue;
      const dx=(v-y)/len, dy=(x-u)/len;
      const next=lw*a.widths[i/2]/2;
      ctx.moveTo(x+dx*rad,y+dy*rad);
      ctx.lineTo(u+dx*next,v+dy*next);
      ctx.lineTo(u-dx*next,v-dy*next);
      ctx.lineTo(x-dx*rad,y-dy*rad);
      ctx.closePath();
      ctx.moveTo(u+next,v);
      ctx.arc(u,v,next,0,Math.PI*2);
      x=u; y=v; rad=next;
    }
    ctx.fill();
  } else {
    ctx.moveTo(x,y);
    for (let i=2;i<n;i+=2) {
      const u=p[i]*w,v=p[i+1]*h;
      if (a.tool==='rect' || a.tool==='line' || a.tool==='underline') ctx.lineTo(u,v);
      else ctx.quadraticCurveTo(x,y,(u+x)/2,(v+y)/2);
      x=u; y=v;
    }
    ctx.lineTo(x,y);
    ctx.stroke();
  }
  ctx.restore();
}

function inkCanvas(pageEl,canvas) {
  const pdf = pageEl.querySelector('.r-canvas');
  const k = Math.min(1,Math.sqrt(4300000/(pdf.width*pdf.height)));
  const w = Math.round(pdf.width*k), h = Math.round(pdf.height*k);
  if (canvas.width!==w || canvas.height!==h) {
    canvas.width = w;
    canvas.height = h;
  }
  return canvas.getContext('2d');
}
function redrawReaderPageAnnotations(n) {
  if (!R?.rendered.has(n)) return;
  const el = R.pageEls[n-1], c = el.querySelector('.r-anno');
  const ink = readerNotesPageList(R.book.id,n).filter(a=>a.t==='ink');
  if (!ink.length) {
    c.width=c.height=1;
    return;
  }
  const ctx = inkCanvas(el,c);
  ctx.clearRect(0,0,c.width,c.height);
  const flash = R.locateFlash;
  for (const a of ink) {
    const dim = flash?.page===n && Date.now()<flash.until && (flash.ids?.has(a.id)||a.id===flash.id) && (Date.now()-flash.start)%400>=200;
    drawReaderInkStroke(ctx,a,c.width,c.height,dim?{alphaMul:.12}:null);
  }
}

function previewInk(st) {
  if (st.frame) return;
  st.frame = requestAnimationFrame(()=>{
    st.frame = 0;
    const c = st.live;
    const ctx = c.getContext('2d');
    const a = st.ann;
    if (a.widths && !st.snapped) {
      const start = Math.max(0,st.drawn-2);
      const segment = {...a,alpha:1,pts:a.pts.slice(start),widths:a.widths.slice(start/2)};
      drawReaderInkStroke(ctx,segment,c.width,c.height);
      st.drawn=a.pts.length;
      return;
    }
    ctx.clearRect(0,0,c.width,c.height);
    if (st.ann.tool==='lasso') ctx.setLineDash([9,6]);
    else ctx.setLineDash([]);
    drawReaderInkStroke(ctx,{...a,alpha:1},c.width,c.height);
  });
}
function inkPressure(e) {
  const tilt = Math.min(1,Math.hypot(e.tiltX,e.tiltY)/75);
  return .36 + Math.sqrt(e.pressure)*.96 + tilt*.08;
}
function sampleInk(st,e) {
  const a=st.ann, p=a.pts, box=st.box;
  let x=readerNoteClamp01((e.clientX-box.left)/box.width);
  let y=readerNoteClamp01((e.clientY-box.top)/box.height);
  // 图形预览会反复替换 pts，起点必须始终取自落笔事件。
  const sx=st.x,sy=st.y;
  if (st.snapped) return readerNoteUpdateStraight(st,[x,y]);
  const distance=Math.hypot((x-st.lastP[0])*box.width,(y-st.lastP[1])*box.height);
  if (distance<.25 && e.type!=='pointerup') return;
  if (distance===0) return;
  if (a.widths && e.type!=='pointerup') {
    // 微小位移滤掉笔尖抖动，快速运笔和抬笔时跟随真实坐标。
    const weight = Math.min(1,.46+distance*.18);
    x=st.lastP[0]+(x-st.lastP[0])*weight;
    y=st.lastP[1]+(y-st.lastP[1])*weight;
  }
  st.lastP=[x,y];
  switch (a.tool) {
    case 'rect': a.pts=[sx,sy,x,sy,x,y,sx,y,sx,sy]; break;
    case 'underline': a.pts=[sx,sy,x,sy]; break;
    case 'line': a.pts=[sx,sy,x,y]; break;
    case 'ellipse':
      a.pts=[];
      for (let i=0;i<=96;i++) {
        const angle=i*Math.PI/48;
        a.pts.push((sx+x+(x-sx)*Math.cos(angle))/2,(sy+y+(y-sy)*Math.sin(angle))/2);
      }
      break;
    default:
      if (a.tool!=='lasso' && Math.hypot(e.clientX-st.holdX,e.clientY-st.holdY)>7) {
        st.holdX=e.clientX; st.holdY=e.clientY;
        readerNoteScheduleStraightHold();
      }
      if (a.widths) {
        const prev=a.widths.at(-1);
        const weight=Math.min(.65,.20+distance*.10);
        a.widths.push(prev+(inkPressure(e)-prev)*weight);
      }
      p.push(x,y);
  }
  previewInk(st);
}

function commitPageEdit(page,before,after) {
  readerNotesBook(R.book.id,true).pages[page] = after;
  readerNotesCleanupPage(R.book.id,page);
  pushReaderNoteHistory({type:'edit',page,before,after:after.slice()});
  redrawReaderPageAnnotations(page);
  renderReaderPageNotePins(page);
  flushReaderNotesSave(page);
}

function eraseAt(st,x,y) {
  const {width:w,height:h} = st.box;
  const updated = [];
  for (const a of st.items) {
    if (a.t==='note') {
      if (Math.hypot((a.x-x)*w,(a.y-y)*h)>20) updated.push(a);
      continue;
    }
    const p=a.pts, radius=11+a.w*w/2;
    let hit=false;
    for (let i=0;i<p.length;i+=2) {
      const j=Math.max(0,i-2);
      if (readerPointSegDist(x*w,y*h,p[j]*w,p[j+1]*h,p[i]*w,p[i+1]*h)<=radius) {hit=true;break;}
    }
    if (!hit) { updated.push(a); continue; }
    st.changed=true;
    if (!readerPrefs.partial) continue;
    let piece;
    for (let i=0;i<p.length;i+=2) {
      const j=Math.max(0,i-2), dx=p[i]-p[j], dy=p[i+1]-p[j+1];
      const steps=Math.max(1,Math.ceil(Math.hypot(dx*w,dy*h)/4));
      for (let k=1;k<=steps;k++) {
        const u=p[j]+dx*k/steps,v=p[j+1]+dy*k/steps;
        if (Math.hypot((u-x)*w,(v-y)*h)<=radius) {piece=null; continue;}
        if (!piece) {
          piece={...a,id:readerNoteGenId('part'),pts:[],widths:a.widths?[]:undefined};
          updated.push(piece);
        }
        piece.pts.push(u,v);
        if (a.widths) piece.widths.push(a.widths[i/2]);
      }
    }
  }
  if (updated.length!==st.items.length) st.changed=true;
  st.items=updated;
}
function moveEraser(st,point) {
  const [x,y]=point, [a,b]=st.last;
  const steps=Math.max(1,Math.ceil(Math.hypot((x-a)*st.box.width,(y-b)*st.box.height)/9));
  for(let i=1;i<=steps;i++) eraseAt(st,a+(x-a)*i/steps,b+(y-b)*i/steps);
  st.last=point;
  if (st.changed && !st.frame) st.frame=requestAnimationFrame(()=>{
    st.frame=0;
    readerNotesBook(R.book.id,true).pages[st.page]=st.items;
    redrawReaderPageAnnotations(st.page);
    renderReaderPageNotePins(st.page);
  });
}

function clearLasso() {
  R.selection?.box.remove();
  R.selection=null;
}
function selectInk(st) {
  clearLasso();
  const path = new Path2D(), p=st.ann.pts;
  path.moveTo(p[0],p[1]);
  for(let i=2;i<p.length;i+=2) path.lineTo(p[i],p[i+1]);
  path.closePath();
  const ctx=st.live.getContext('2d');
  const ids = new Set();
  let l=1,t=1,r=0,b=0;
  for (const a of readerNotesPageList(R.book.id,st.page)) {
    const pts=a.t==='note'?[a.x,a.y]:a.pts;
    let hit=false;
    for (let i=0;i<pts.length;i+=2) {
      const j=Math.max(0,i-2);
      if (ctx.isPointInPath(path,pts[i],pts[i+1]) ||
          ctx.isPointInPath(path,(pts[i]+pts[j])/2,(pts[i+1]+pts[j+1])/2)) {hit=true;break;}
    }
    if (!hit) continue;
    ids.add(a.id);
    for(let i=0;i<pts.length;i+=2) {
      l=Math.min(l,pts[i]); t=Math.min(t,pts[i+1]);
      r=Math.max(r,pts[i]); b=Math.max(b,pts[i+1]);
    }
  }
  if (ids.size) {
    const box=document.createElement('div');
    box.className='ink-selection';
    st.pageEl.append(box);
    R.selection={page:st.page,ids,l,t,r,b,box};
    positionSelection(R.selection);
  }
  renderReaderNoteBar();
}
function positionSelection(s) {
  s.box.style.cssText=`left:${s.l*100}%;top:${s.t*100}%;width:${(s.r-s.l)*100}%;height:${(s.b-s.t)*100}%`;
}
function changeSelection(k,dx=0,dy=0) {
  const s=R.selection, x=(s.l+s.r)/2,y=(s.t+s.b)/2;
  const u=v=>x+(v-x)*k+dx,v=y0=>y+(y0-y)*k+dy;
  if (u(s.l)<0 || u(s.r)>1 || v(s.t)<0 || v(s.b)>1) {
    positionSelection(s);
    return showToast('选区超出页面');
  }
  const before=readerNotesPageList(R.book.id,s.page);
  const after=[];
  for(const a of before) {
    if (!s.ids.has(a.id)) after.push(a);
    else if (k) {
      const at=new Date().toISOString();
      after.push(a.t==='note'?{...a,x:u(a.x),y:v(a.y),at}:
        {...a,w:rClamp(a.w*k,.0008,.08),pts:a.pts.map((n,i)=>i%2?v(n):u(n)),at});
    }
  }
  commitPageEdit(s.page,before,after);
  if (!k) clearLasso();
  else {
    Object.assign(s,{l:u(s.l),r:u(s.r),t:v(s.t),b:v(s.b)});
    positionSelection(s);
  }
  renderReaderNoteBar();
}

function onReaderNotePointerDown(e) {
  const r=R;
  if (!r?.ready || !e.target.closest('#rScroll') || e.target.closest('button')) return;
  if (e.pointerType!=='touch' && e.button!==0) return;
  if (r.overlay.classList.contains('select-text')) return;
  const pen=e.pointerType==='pen', touch=e.pointerType==='touch';
  const active = r.noteStroke || r.noteErase || r.noteTap || r.drag;
  if (touch && active?.finger) {
    // 手指书写时第二指落下，取消本次预览，双指接管平移和缩放。Pencil 不走这里。
    readerNoteClearHoldTimer();
    cancelAnimationFrame(active.frame);
    active.live?.remove();
    if (r.noteErase?.changed) {
      readerNotesBook(r.book.id,true).pages[active.page]=active.before;
      redrawReaderPageAnnotations(active.page);
      renderReaderPageNotePins(active.page);
    }
    if (r.drag) positionSelection(r.selection);
    r.noteStroke=r.noteErase=r.noteTap=r.drag=null;
    r.touches.set(active.pointerId,active.finger);
    return startReaderTouch(r,e);
  }
  if (active || r.pinch) return;
  if (touch && (!r.noteMode || !readerPrefs.finger)) return startReaderTouch(r,e);
  if (pen) {
    r.pagesEl.style.removeProperty('--swipe');
    r.touches.clear();
    if (!r.noteMode) toggleReaderNoteMode(true);
  }
  if (!r.noteMode || r.touches.size) return;
  const pageEl=e.target.closest('.r-page.rendered');
  if (!pageEl) return;
  e.preventDefault();
  readerTouchScrollEndActive();
  if (r.noteEditor) closeReaderNoteEditor(true);
  if (e.isTrusted) r.scrollEl.setPointerCapture(e.pointerId);
  const page=+pageEl.dataset.page, box=pageEl.getBoundingClientRect();
  const [x,y]=readerNotePointFromEvent(pageEl,e);
  const st={pointerId:e.pointerId,page,pageEl,box,x,y,sx:e.clientX,sy:e.clientY};
  if (touch) st.finger=e;
  if (e.target.closest('.ink-selection')) { r.drag=st; return; }
  const tool=r.noteTool;
  if (tool==='note') { r.noteTap=st; return; }
  if (tool==='eraser') {
    const before=readerNotesPageList(r.book.id,page);
    r.noteErase={...st,before,items:before,last:[x,y]};
    moveEraser(r.noteErase,[x,y]);
    return;
  }
  const ann={id:readerNoteGenId(tool),t:'ink',tool,pts:[x,y],
    c:tool==='lasso'?'#0d74ce':readerNoteCurrentColor(tool),w:readerNoteCurrentWidth(tool),
    alpha:r.opacity[tool]??(tool==='marker'?.36:1),at:new Date().toISOString()};
  if (pen && tool==='pen') ann.widths=[inkPressure(e)];
  if (!r.live) {
    r.live=document.createElement('canvas');
    r.live.className='ink-preview';
  }
  const live=r.live;
  pageEl.append(live);
  inkCanvas(pageEl,live).clearRect(0,0,live.width,live.height);
  live.style.opacity=ann.alpha;
  r.noteStroke={...st,ann,live,drawn:0,lastP:[x,y],holdX:e.clientX,holdY:e.clientY};
  previewInk(r.noteStroke);
}

function onReaderNotePointerMove(e) {
  const r=R;
  if (!r) return;
  const id=e.pointerId;
  if (r.touches.has(id)) return moveReaderTouch(r,e);
  if (r.drag?.pointerId===id) {
    r.selection.box.style.transform=`translate(${e.clientX-r.drag.sx}px,${e.clientY-r.drag.sy}px)`;
  } else if (r.noteErase?.pointerId===id) {
    moveEraser(r.noteErase,readerNotePointFromEvent(r.noteErase.pageEl,e));
  } else if (r.noteStroke?.pointerId===id) {
    const st = r.noteStroke;
    const samples = ['pen','ball','marker','lasso'].includes(st.ann.tool) && e.getCoalescedEvents?.();
    if (samples?.length) {
      for (const sample of samples) sampleInk(st,sample);
    } else sampleInk(st,e);
    e.preventDefault();
  }
}
function onReaderNotePointerUp(e) {
  const r=R;
  if (!r) return;
  const id=e.pointerId;
  if (r.touches.has(id)) return endReaderTouch(r,e);
  const up=e.type==='pointerup';
  if (r.drag?.pointerId===id) {
    const d=r.drag;
    r.drag=null;
    if (up) changeSelection(1,(e.clientX-d.sx)/d.box.width,(e.clientY-d.sy)/d.box.height);
    else positionSelection(r.selection);
  } else if (r.noteTap?.pointerId===id) {
    const t=r.noteTap;
    r.noteTap=null;
    if (up && Math.hypot(e.clientX-t.sx,e.clientY-t.sy)<12) createReaderNoteAt(t.page,t.pageEl,t.x,t.y);
  } else if (r.noteErase?.pointerId===id) {
    const er=r.noteErase;
    r.noteErase=null;
    cancelAnimationFrame(er.frame);
    if (er.changed) commitPageEdit(er.page,er.before,er.items);
  } else if (r.noteStroke?.pointerId===id) {
    const st=r.noteStroke;
    if (up) sampleInk(st,e);
    readerNoteClearHoldTimer();
    cancelAnimationFrame(st.frame);
    st.live.remove();
    r.noteStroke=null;
    if (st.ann.tool==='lasso') return selectInk(st);
    if (!up && st.ann.pts.length===2) return;
    if (['ellipse','rect','line','underline'].includes(st.ann.tool) && st.ann.pts.length===2) return;
    readerNotesEnsurePage(r.book.id,st.page).push(st.ann);
    pushReaderNoteHistory({type:'addInk',page:st.page,ann:st.ann});
    const canvas=st.pageEl.querySelector('.r-anno');
    drawReaderInkStroke(inkCanvas(st.pageEl,canvas),st.ann,canvas.width,canvas.height);
    flushReaderNotesSave(st.page);
  }
}
