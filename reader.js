function readerButton(action,label,icon,id='',extra='') {
  return `<button type="button" class="r-btn" data-action="reader-${action}" title="${label}" aria-label="${label}" ${id ? `id="${id}"` : ''} ${extra}>${readerIcons[icon]}</button>`;
}

function computeReaderPosition(r) {
  const sc = r.scrollEl, y = sc.scrollTop + readerProbeOffset(r);
  let idx = r.currentPage-1;
  const {tops,heights} = r.metrics;
  if (r.layout === 'continuous') {
    while (idx && y+1 < tops[idx]) idx--;
    while (idx+1 < r.total && y+1 >= tops[idx+1]) idx++;
  }
  const bottom = sc.scrollTop > 0 && sc.scrollTop >= sc.scrollHeight-sc.clientHeight-1;
  const ratio = bottom && (idx === r.total-1 || r.layout !== 'continuous') ? 1 :
    rClamp((y-tops[idx])/heights[idx],0,1);
  return {page:idx+1,ratio};
}
function readerCenter(r) {
  return (r.scrollEl.scrollLeft + r.scrollW/2 - r.left)/r.pageWidth;
}
function setReaderCenter(r,value) {
  r.scrollEl.scrollLeft = r.left + r.pageWidth*value - r.scrollW/2;
}

// 页面占位不含位图。用同一组尺寸定位、命中测试和恢复阅读锚点。
function sizeReader(r) {
  const sc = r.scrollEl;
  r.scrollW = sc.clientWidth;
  r.scrollH = sc.clientHeight;
  const base = r.scrollW-12;
  if (r.fit === 'width') r.zoom = 1;
  if (r.fit === 'page') r.zoom = Math.min(1,(r.scrollH-12)*r.aspects[r.currentPage-1]/base);
  const w = r.pageWidth = base*r.zoom;
  const continuous = r.layout === 'continuous';
  const slot = Math.max(r.scrollW, w+12);
  const tops = [], heights = [];
  let bottom = 6;
  r.left = (slot-w)/2;
  r.pagesEl.classList.toggle('horizontal',r.layout==='horizontal');
  r.scrollEl.classList.toggle('turn-pages',r.layout==='horizontal');
  r.pagesEl.style.width = slot+'px';
  r.pageEls.forEach((el,i)=>{
    const h = w/r.aspects[i];
    const top = continuous ? bottom : Math.max(6,(r.scrollH-h)/2);
    tops.push(top);
    heights.push(h);
    const delta = i+1-r.currentPage;
    const visible = continuous || !delta || (r.layout === 'horizontal' && Math.abs(delta) === 1);
    el.hidden = !visible;
    if (!visible) return;
    const x = r.left+(continuous ? 0 : slot*delta);
    el.style.cssText = `width:${w}px;height:${h}px;top:${top}px;left:${x}px`;
    if (continuous || !delta) bottom = top+h+10;
  });
  r.pagesEl.style.height = Math.max(r.scrollH,bottom-4)+'px';
  r.metrics = {tops,heights};
}

function relayoutReaderPreserve() {
  if (!R?.ready) return;
  const r = R, center = readerCenter(r);
  sizeReader(r);
  setReaderCenter(r,center);
  r.scrollEl.scrollTop = readerScrollForPosition(r,r.currentPage,r.ratio);
  updateReaderChrome();
  scheduleReaderRender();
  scheduleReaderSave();
}
function readerSetZoom(zoom,fit='custom') {
  if (!R?.ready) return;
  R.fit = fit;
  R.zoom = rClamp(zoom,0.35,4);
  relayoutReaderPreserve();
}

function releaseReaderPage(r,n) {
  r.tasks.get(n)?.task?.cancel();
  r.tasks.delete(n);
  const rec = r.rendered.get(n);
  if (!rec) return;
  rec.text?.cancel();
  rec.page.cleanup();
  r.rendered.delete(n);
  const el = r.pageEls[n-1];
  el.classList.remove('rendered');
  for (const canvas of el.querySelectorAll('canvas')) canvas.width = canvas.height = 0;
  el.replaceChildren();
}

function scheduleReaderRender() {
  const r = R;
  if (!r?.ready || r.pinch) return;
  const sc = r.scrollEl;
  const {tops,heights} = r.metrics;
  let low = r.currentPage, high = low;
  if (r.layout === 'continuous') {
    while (low > 1 && tops[low-2]+heights[low-2] > sc.scrollTop) low--;
    while (high < r.total && tops[high] < sc.scrollTop+sc.clientHeight) high++;
  }
  const wanted = new Map();
  const budget = Math.min(7500000,12500000/(high-low+1));
  for (let n=low;n<=high;n++) wanted.set(n,budget);
  if (high < r.total) wanted.set(high+1,1250000);
  if (low > 1) wanted.set(low-1,1250000);
  for (const n of new Set([...r.rendered.keys(),...r.tasks.keys()])) {
    if (!wanted.has(n) && r.noteStroke?.page !== n) releaseReaderPage(r,n);
  }
  for (const [n,pixels] of wanted) {
    if (r.tasks.size >= 2) break;
    if (r.tasks.has(n) || r.failed.has(n)) continue;
    const width = Math.round(Math.min(r.pageWidth*Math.min(devicePixelRatio,2),Math.sqrt(pixels*r.aspects[n-1])));
    const old = r.rendered.get(n);
    if (old && Math.abs(old.canvas.width-width) < 2) {
      if (r.overlay.classList.contains('select-text') && old.textWidth!==r.pageWidth) renderTextLayer(r,n).catch(readerFailure);
      continue;
    }
    renderPage(n,r.token,width).catch(readerFailure);
  }
}

async function renderPage(n,token,width) {
  const r = R, el = r.pageEls[n-1], rec = {};
  r.tasks.set(n,rec);
  const canvas = document.createElement('canvas');
  try {
    const page = await r.pdf.getPage(n);
    if (r.tasks.get(n) !== rec) return;
    const vp = page.getViewport({scale:1});
    const aspect = vp.width/vp.height;
    if (Math.abs(aspect-r.aspects[n-1]) > 0.00001) {
      r.aspects[n-1] = aspect;
      const center = readerCenter(r);
      const pos = r.ready ? computeReaderPosition(r) : {page:r.currentPage,ratio:r.ratio};
      sizeReader(r);
      setReaderCenter(r,center);
      r.scrollEl.scrollTop = readerScrollForPosition(r,pos.page,pos.ratio);
    }
    canvas.className = 'r-canvas';
    canvas.width = width || Math.round(Math.min(r.pageWidth*Math.min(devicePixelRatio,2),Math.sqrt(7500000*aspect)));
    canvas.height = Math.round(canvas.width/aspect);
    const viewport = page.getViewport({scale:canvas.width/vp.width});
    rec.task = page.render({canvasContext:canvas.getContext('2d',{alpha:false}),viewport});
    await rec.task.promise;
    if (r.tasks.get(n) !== rec) return;
    const old = r.rendered.get(n);
    if (old) {
      old.canvas.replaceWith(canvas);
      old.canvas.width = old.canvas.height = 0;
      old.canvas = canvas;
    } else {
      el.innerHTML = '<canvas class="r-anno" width="1" height="1"></canvas><div class="r-note-layer"></div>';
      el.prepend(canvas);
      r.rendered.set(n,{page,canvas});
      renderReaderPageNotePins(n);
    }
    el.classList.add('rendered');
    redrawReaderPageAnnotations(n);
    if (r.overlay.classList.contains('select-text')) renderTextLayer(r,n).catch(readerFailure);
  } catch (error) {
    if (error.name !== 'RenderingCancelledException' && !r.destroyed) {
      r.failed.add(n);
      if (!r.ready) throw error;
      if (!r.rendered.has(n)) el.innerHTML = `<button class="retry-page" data-action="reader-reload" data-page="${n}">重新加载第 ${n} 页</button>`;
      readerFailure(error);
    }
  } finally {
    if (!canvas.isConnected) canvas.width = canvas.height = 0;
    if (r.tasks.get(n) === rec) r.tasks.delete(n);
    if (R === r) scheduleReaderRender();
  }
}
async function renderTextLayer(r,n) {
  const rec = r.rendered.get(n), host = r.pageEls[n-1];
  if (rec.textWidth === r.pageWidth) return;
  rec.textWidth = r.pageWidth;
  rec.text?.cancel();
  host.querySelector('.textLayer')?.remove();
  const tc = await rec.page.getTextContent();
  if (r.rendered.get(n) !== rec || !r.overlay.classList.contains('select-text')) {
    rec.textWidth = null;
    return;
  }
  const layer = document.createElement('div');
  layer.className = 'textLayer';
  const scale = r.pageWidth / rec.page.getViewport({scale:1}).width;
  layer.style.setProperty('--scale-factor',scale);
  host.append(layer);
  if (tc.items.some(it=>it.str?.trim())) {
    rec.text = pdfjsLib.renderTextLayer({textContentSource:tc,container:layer,viewport:rec.page.getViewport({scale})});
    await rec.text.promise;
  } else {
    layer.classList.add('ocr');
    const measure = document.createElement('canvas').getContext('2d');
    const family = getComputedStyle(host).fontFamily;
    for (const line of readerOcrPageLines(r.book.id,n)) {
      const span = document.createElement('span');
      span.textContent = line.text;
      const width = (line.x1-line.x0)*r.pageWidth;
      const size = rClamp(width/line.text.length,r.pageWidth*.014,r.pageWidth*.035);
      measure.font = `${size}px ${family}`;
      const stretch = width/measure.measureText(line.text).width;
      span.style.cssText = `left:${100*line.x0}%;top:${100*line.y}%;font-size:${size}px;transform:translateY(-50%) scaleX(${stretch})`;
      layer.append(span);
    }
    if (!layer.childElementCount && n===r.currentPage) showToast('本页没有可选文字');
  }
}

function setupReaderGestures(r) {
  r.overlay.querySelector('[data-action="reader-copy"]').addEventListener('mousedown', e=>e.preventDefault());
  r.overlay.addEventListener('pointerdown', e=>{
    if (!e.target.closest('.brush-picker')) r.overlay.querySelector('.brush-picker')?.removeAttribute('open');
    if (!e.target.closest('#readerMenu,#rMore,#rZoomLbl')) readerEl('readerMenu').hidden = true;
  });
  r.scrollEl.addEventListener('gesturestart', e=>e.preventDefault());
  r.scrollEl.addEventListener('touchstart', e=>{
    // 普通单指交给系统滚动。仅在落笔或接管双指手势时阻止 Safari 接管。
    if (e.cancelable && (r.noteStroke || r.noteErase || r.noteTap || r.drag ||
        e.changedTouches[0].touchType==='stylus' && !r.overlay.classList.contains('select-text') ||
        e.touches.length>1)) e.preventDefault();
  },{passive:false});
  r.scrollEl.addEventListener('touchmove', e=>{
    if (e.touches.length > 1 && e.cancelable) e.preventDefault();
  },{passive:false});
  r.scrollEl.addEventListener('click', e=>{
    const span=e.target.closest('.textLayer span');
    if (!span || !r.overlay.classList.contains('select-text')) return;
    const selection=getSelection();
    if (!selection.isCollapsed && selection.containsNode(span,true)) return;
    selection.selectAllChildren(span);
  });
  r.overlay.addEventListener('input', e=>{
    if (e.target.id === 'inkOpacity') {
      r.opacity[r.noteTool] = Number(e.target.value)/100;
      saveBrush();
    }
  });
  r.observer = new ResizeObserver(()=>{ if (R===r && r.ready) onReaderWindowResize(); });
  r.observer.observe(r.scrollEl);
}
function touchPair(r) {
  const [a,b] = r.touches.values();
  const box = r.scrollEl.getBoundingClientRect();
  return {x:(a.clientX+b.clientX)/2-box.left,y:(a.clientY+b.clientY)/2-box.top,
    d:Math.max(1,Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY))};
}
function startReaderTouch(r,e) {
  if (r.touches.size>=2) return;
  r.touches.set(e.pointerId,e);
  if (r.touches.size===1) {
    if (!r.noteMode && r.layout!=='horizontal') return;
    if (e.isTrusted) r.scrollEl.setPointerCapture(e.pointerId);
    return readerTouchScrollStart(e);
  }
  readerTouchScrollEndActive();
  const start = touchPair(r), sc = r.scrollEl;
  let index = r.currentPage-1;
  const y = sc.scrollTop+start.y;
  if (r.layout==='continuous') {
    while (index && r.metrics.tops[index]>y) index--;
    while (index+1<r.total && r.metrics.tops[index+1]<=y) index++;
  }
  r.pinch = {start,now:start,index,zoom:r.zoom,
    u:(sc.scrollLeft+start.x-r.left)/r.pageWidth,v:(y-r.metrics.tops[index])/r.metrics.heights[index]};
}
function moveReaderTouch(r,e) {
  r.touches.set(e.pointerId,e);
  const p = r.pinch;
  if (!p) {
    const t = r.touchScroll;
    if (!t) return;
    readerTouchScrollMove(e);
    if (r.layout==='horizontal') {
      const dx = e.clientX-t.startX+r.scrollEl.scrollLeft-t.startLeft;
      t.swipe = Math.abs(dx)>Math.abs(e.clientY-t.startY) ? dx : 0;
      r.pagesEl.style.setProperty('--swipe',t.swipe+'px');
    }
    return;
  }
  p.now = touchPair(r);
  p.zoom = rClamp(r.zoom*p.now.d/p.start.d,0.35,4);
  const k = p.zoom/r.zoom;
  const x = p.now.x + r.scrollEl.scrollLeft - k*(r.scrollEl.scrollLeft+p.start.x);
  const y = p.now.y + r.scrollEl.scrollTop - k*(r.scrollEl.scrollTop+p.start.y);
  r.pagesEl.style.transform = `translate(${x}px,${y}px) scale(${k})`;
}
function endReaderTouch(r,e) {
  r.touches.delete(e.pointerId);
  const p = r.pinch;
  r.pagesEl.style.removeProperty('--swipe');
  r.pagesEl.style.transform = '';
  if (p) {
    r.pinch = null;
    r.zoom = p.zoom;
    r.fit = 'custom';
    sizeReader(r);
    r.scrollEl.scrollLeft = r.left + p.u*r.pageWidth-p.now.x;
    r.scrollEl.scrollTop = r.metrics.tops[p.index]+p.v*r.metrics.heights[p.index]-p.now.y;
    const pos = computeReaderPosition(r);
    r.currentPage = pos.page;
    r.ratio = pos.ratio;
    updateReaderChrome();
    scheduleReaderRender();
    scheduleReaderSave();
    return;
  }
  const swipe = r.touchScroll?.swipe;
  if (Math.abs(swipe)>48 && e.type==='pointerup') {
    readerTouchScrollEndActive();
    readerGotoDelta(-Math.sign(swipe));
  } else readerTouchScrollFinish(e);
}

function readerCommand(action,el) {
  const r = R;
  if (!r?.ready) return false;
  const menu = readerEl('readerMenu');
  switch(action) {
    case 'reader-options': {
      menu.hidden = !menu.hidden;
      const choices = (options,key)=>options.map(([value,label])=>
        `<button data-action="reader-${key}" data-value="${value}" aria-pressed="${r[key]===value}">${label}</button>`).join('');
      readerEl('readerOptions').innerHTML = `<div>${choices([['continuous','连续'],['single','单页'],['horizontal','横向翻页']],'layout')}</div>
        <div>${readerButton('zoom-out','缩小','minus')}${choices([['width','适宽'],['page','整页']],'fit')}${readerButton('zoom-in','放大','plus')}</div>
        <button class="narrow-action" data-action="reader-bookmark">${state.reading[r.book.id]?.bookmarks?.includes(r.currentPage)?'删除书签':'添加书签'}</button>
        <button data-action="reader-select">${r.overlay.classList.contains('select-text')?'结束选取':'选取文字'}</button>
        <button data-action="reader-export">导出批注 PDF</button>
        <button data-action="reader-original">保存原始 PDF</button>
        <button data-action="export-data">备份进度与笔记</button>`;
      return true;
    }
    case 'reader-layout':
      r.layout = el.dataset.value;
      relayoutReaderPreserve();
      break;
    case 'reader-fit':
      readerSetZoom(1,el.dataset.value);
      if (r.fit==='page') gotoReaderPage(r.currentPage);
      break;
    case 'reader-copy': {
      const text=getSelection().toString().trim();
      if (!text) return showToast('轻点文字或长按选取后复制');
      (window.studyPad?studyPad.copy(text):navigator.clipboard.writeText(text)).then(()=>showToast('已复制'),readerFailure);
      break;
    }
    case 'reader-end-select':
    case 'reader-select':
      if (r.noteMode) toggleReaderNoteMode(false);
      if (r.overlay.classList.toggle('select-text')) {
        for (const n of r.rendered.keys()) renderTextLayer(r,n).catch(readerFailure);
      } else getSelection().removeAllRanges();
      break;
    case 'reader-search':
      if (!r.outlineOpen) toggleReaderOutline();
      setReaderOutlineTab('search');
      readerEl('rFind')?.focus();
      break;
    case 'reader-bookmark': {
      if (!state.reading[r.book.id]) state.reading[r.book.id] = {bookmarks:[]};
      const item = state.reading[r.book.id];
      const marks = new Set(item.bookmarks);
      if (!marks.delete(r.currentPage)) marks.add(r.currentPage);
      item.bookmarks = Array.from(marks).sort((a,b)=>a-b);
      persistNow();
      updateReaderChrome();
      if (r.outlineOpen && r.outlineTab==='marks') readerPanel(r);
      break;
    }
    case 'reader-export': case 'reader-original':
      exportBook(action==='reader-export').catch(readerFailure);
      break;
    case 'reader-reload':
      r.failed.delete(+el.dataset.page);
      scheduleReaderRender();
      break;
    case 'reader-lasso-delete': changeSelection(0); break;
    case 'reader-lasso-plus': changeSelection(1.15); break;
    case 'reader-lasso-minus': changeSelection(1/1.15); break;
    case 'reader-erase-type':
      readerPrefs.partial = !readerPrefs.partial;
      saveBrush();
      renderReaderNoteBar();
      break;
    case 'reader-finger':
      readerPrefs.finger = !readerPrefs.finger;
      saveBrush();
      renderReaderNoteBar();
      break;
    default: return false;
  }
  menu.hidden = true;
  return true;
}

function stopReaderPanel(r) {
  r.thumbs?.disconnect();
  r.searchToken = null;
  for (const c of r.outlineListEl.querySelectorAll('canvas')) c.width = c.height = 0;
}

function readerPanel(r) {
  const list = r.outlineListEl;
  if (r.outlineTab === 'marks') {
    list.innerHTML = (state.reading[r.book.id]?.bookmarks || []).filter(Number.isInteger).map(n=>
      `<button class="r-outline-item" data-action="reader-outline-go" data-page="${n}">第 ${n} 页 ${readerIcons.bookmark}</button>`
    ).join('') || '<div class="r-outline-empty">暂无书签</div>';
  } else if (r.outlineTab === 'search') {
    list.innerHTML = `<form id="rFindForm"><input type="search" id="rFind" class="input" placeholder="搜索本书" aria-label="搜索本书" required><button class="r-btn">搜索</button></form><div id="rFindInfo"></div><div id="rHits"></div>`;
    readerEl('rFindForm').onsubmit = event=>{
      event.preventDefault();
      searchReader(r,readerEl('rFind').value).catch(readerFailure);
    };
  } else {
    list.innerHTML = `<div class="r-thumbs">${r.pageEls.map((_,i)=>`<button data-action="reader-outline-go" data-page="${i+1}"><span style="aspect-ratio:${r.aspects[i]}"></span>${i+1}</button>`).join('')}</div>`;
    const queue = new Set();
    let busy = false;
    const observer = r.thumbs = new IntersectionObserver(async entries=>{
      for (const {target,isIntersecting} of entries) {
        if (isIntersecting) queue.add(target);
        else {
          queue.delete(target);
          const canvas = target.querySelector('canvas');
          if (canvas) { canvas.width = canvas.height = 0; canvas.remove(); }
        }
      }
      if (busy) return;
      busy = true;
      try {
        while (queue.size && r.thumbs===observer && r.outlineOpen && r.outlineTab==='thumb' && R===r) {
          const host = queue.values().next().value;
          const n = +host.dataset.page;
          const page = await r.pdf.getPage(n);
          if (!queue.has(host) || !host.isConnected) continue;
          const canvas = document.createElement('canvas');
          const viewport = page.getViewport({scale:210/page.getViewport({scale:1}).width});
          canvas.width = 210;
          canvas.height = viewport.height;
          await page.render({canvasContext:canvas.getContext('2d'),viewport}).promise;
          if (queue.delete(host) && host.isConnected) host.firstElementChild.replaceChildren(canvas);
          if (!r.rendered.has(n)) page.cleanup();
        }
      } catch (error) {
        if (!r.destroyed) readerFailure(error);
      } finally { busy = false; }
    },{root:list,rootMargin:'100px'});
    list.querySelectorAll('button').forEach(btn=>observer.observe(btn));
    markReaderOutlinePage(true);
  }
}

async function searchReader(r,query) {
  const clean = s=>s.normalize('NFKC').toLowerCase().replace(/\s/g,'');
  const needle = clean(query);
  if (!needle) return;
  const token = r.searchToken = {};
  const hits = readerEl('rHits'), info = readerEl('rFindInfo');
  hits.replaceChildren();
  let readable = 0;
  for (let n=1;n<=r.total;n++) {
    if (r.searchToken!==token) return;
    const ocr = READER_OCR_PAGES[r.book.id]?.[n-1];
    let text = Array.isArray(ocr) ? ocr.map(x=>typeof x==='string'?x:x[0]).join('') : ocr;
    if (!text) {
      const page = await r.pdf.getPage(n);
      text = (await page.getTextContent()).items.map(i=>i.str).join('');
      if (!r.rendered.has(n)) page.cleanup();
    }
    if (r.searchToken!==token) return;
    const body = clean(text);
    if (body) readable++;
    const at = body.indexOf(needle);
    if (at>=0) {
      hits.insertAdjacentHTML('beforeend',`<button class="r-outline-item" data-action="reader-outline-go" data-page="${n}"><span>${esc(body.slice(Math.max(0,at-12),at))}<mark>${esc(body.slice(at,at+needle.length))}</mark>${esc(body.slice(at+needle.length,at+needle.length+20))}</span><b>${n}</b></button>`);
    }
    if (n%6===0) {
      info.textContent = `已搜索 ${n} / ${r.total} 页`;
      await new Promise(resolve=>setTimeout(resolve,10));
    }
  }
  info.textContent = readable ? `找到 ${hits.childElementCount} 页${readable<r.total ? `，${r.total-readable} 页无文字层` : ''}` : '本书没有可搜索的文字';
}
