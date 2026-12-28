let libraryDB, readerPrefs = {};

function readerFailure(error) {
  console.error(error);
  if (error.name === 'UnknownError' && /Blob|File/.test(error.message)) {
    return showToast('浏览器无法保存 PDF，请退出无痕浏览并检查可用空间',7000,true);
  }
  showToast(error.name === 'QuotaExceededError' ? '存储空间不足，请导出笔记并清理离线教材' : error.message, 7000, true);
}

function libraryRead(store, key) {
  const objectStore = libraryDB.transaction(store).objectStore(store);
  const req = key !== undefined ? objectStore.get(key) :
    store === 'books' ? objectStore.getAllKeys() : objectStore.getAll();
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function libraryWrite(store, write) {
  return new Promise((resolve, reject) => {
    const tx = libraryDB.transaction(store, 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
    write(tx.objectStore(store));
  });
}

async function openLibrary() {
  libraryDB = await new Promise((resolve, reject) => {
    const req = indexedDB.open('qy_tax_library', 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('books');
      req.result.createObjectStore('notes', {keyPath:['id','page']});
    };
    req.onerror = () => reject(req.error);
    req.onsuccess = () => resolve(req.result);
  });
  // 只有迁移事务提交后才从原存档移除手写数据。
  if (Object.keys(state.readerNotes).length) {
    await replaceStoredNotes();
    persistNow();
  } else {
    for (const {id, page, items, time} of await libraryRead('notes')) {
      const book = readerNotesBook(id, true);
      book.pages[page] = items;
      book.updatedAt = time;
    }
  }
}

function replaceStoredNotes() {
  return libraryWrite('notes', store => {
    store.clear();
    for (const [id, book] of Object.entries(state.readerNotes)) {
      for (const [page, items] of Object.entries(book.pages)) {
        store.put({id, page:Number(page), items, time:book.updatedAt});
      }
    }
  });
}

function flushReaderNotesSave(page) {
  const id = R.book.id, items = readerNotesPageList(id, page);
  const time = new Date().toISOString();
  if (items.length) state.readerNotes[id].updatedAt = time;
  const label = R.noteEditor && readerEl('rneSave');
  if (label) label.textContent = '保存中…';
  libraryWrite('notes', store => {
    if (items.length) store.put({id, page, items, time});
    else store.delete([id,page]);
  }).then(() => {
    if (label) label.textContent = '已保存';
  }, error => {
    if (label) label.textContent = '保存失败';
    readerFailure(error);
  });
  if (R.outlineOpen) refreshReaderOutlineNotes();
}

async function importBooks(files, folder) {
  if (BookStore.importing) return showToast(BookStore.importing);
  const pending = BookStore.pendingBook;
  const opts = BookStore.pendingOpts;
  BookStore.pendingBook = null;
  const byName = new Map(files.map(file=>[file.name.normalize('NFC'),file]));
  const matched = BOOKS.filter(book=>byName.has(book.file));
  if (!matched.length) return showToast(pending ? '请选择 ' + BOOK_MAP.get(pending).file : '未找到与书架同名的 PDF',5000);
  const batch = folder || files.length > 1;
  const queue = matched.filter(book=>!batch || !BookStore.cached.has(book.file));
  if (!queue.length) return showToast(`匹配的 ${matched.length} 本教材已全部离线保存`);
  let saved = 0;
  BookStore.importing = `正在保存 0 / ${queue.length} 本`;
  if (getViewFromHash()==='reader' && !R) render({keepScroll:true});
  try {
    // 每本单独提交，重新选择同一目录时只补齐尚未保存的书。
    for (const {file:name} of queue) {
      const file = byName.get(name);
      const header = await file.slice(0,1024).text();
      if (!header.includes('%PDF-')) throw Error(name + ' 不是有效的 PDF');
      await libraryWrite('books', store => store.put(file.slice(0,file.size,'application/pdf'), name));
      BookStore.cached.add(name);
      BookStore.importing = `正在保存 ${++saved} / ${queue.length} 本`;
      const status = document.getElementById('shelfCount');
      if (status) status.textContent = BookStore.importing;
    }
  } finally {
    BookStore.importing = '';
    if (getViewFromHash()==='reader' && !R) render({keepScroll:true});
  }
  if (pending && BookStore.hasFile(BOOK_MAP.get(pending).file)) {
    await openReaderBook(pending, opts);
  } else if (pending) {
    showToast('请选择 ' + BOOK_MAP.get(pending).file, 5000);
  } else {
    showToast(`已保存 ${saved} 本，离线教材 ${BookStore.cached.size} / ${BOOKS.length} 本`, 4000);
  }
}

async function manageShelf() {
  const space = await navigator.storage?.estimate?.();
  const mb = bytes => Math.round(bytes / 1048576).toLocaleString() + ' MB';
  const books = BOOKS.filter(b => BookStore.cached.has(b.file));
  // WebKit 的网站用量估算可能漏掉 IndexedDB 中的 PDF，只读 Blob 大小，不展开文件。
  const sizes = await Promise.all(books.map(async b => (await libraryRead('books',b.file)).size));
  const total = sizes.reduce((sum,size)=>sum+size,0);
  const installed = !!window.studyPad || (!!navigator.serviceWorker?.controller && !!await caches.match(new URL('./',location.href)));
  modalOpen='shelf';
  const status = window.studyPad ? `离线副本 ${mb(total)}` : (installed ? '应用已缓存' : '应用尚未缓存') +
    `　教材 ${mb(total)}` + (space?.quota ? `　网站配额 ${mb(space.quota)}` : '');
  openModal(modalHead('离线管理',status) +
    `<div class="offline-books">${books.map(b => `<div><span>${esc(b.file)}</span><button class="btn" data-action="remove-offline" data-id="${b.id}">移除</button></div>`).join('') || (window.studyPad?'从文件夹读取教材无需导入副本':'用「导入 PDF」保存离线教材')}</div>
    <button class="btn btn-soft" data-action="export-data">备份进度与笔记</button>
    ${window.studyPad?'<button class="btn btn-soft" data-action="import-books">导入 PDF 副本</button>':'<button class="btn btn-soft" data-action="reader-pick-folder">临时打开文件夹</button>'}`);
}

async function removeBook(id) {
  const {file} = BOOK_MAP.get(id);
  if (!confirm(`移除离线副本「${file}」？保留进度与笔记。`)) return;
  await libraryWrite('books', store => store.delete(file));
  BookStore.cached.delete(file);
  render({keepScroll:true});
  await manageShelf();
}

function downloadReaderFile(blob, name) {
  if (window.studyPad) return studyPad.save(blob,name);
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}

async function exportBook(merge) {
  const r = R;
  if (r.exporting) return;
  r.exporting = true;
  try {
    if (!merge && r.source.kind==='native') return await studyPad.original(r.book.file);
    const file = r.source.kind === 'url' ? await (await fetch(r.source.url)).blob() : r.source.file;
    if (!merge) return downloadReaderFile(file, r.book.file);
    const pages = structuredClone(state.readerNotes[r.book.id]?.pages || {});
    if (!Object.keys(pages).length) return showToast('本书还没有批注');
    showToast('正在生成批注 PDF，请保持阅读器打开', 9000);
    if (!window.PDFLib) await import('./pdf-lib.min.js');
    const doc = await PDFLib.PDFDocument.load(await file.arrayBuffer(), {updateMetadata:false});
    const canvas = document.createElement('canvas');
    for (const [n, items] of Object.entries(pages)) {
      if (R !== r) return;
      const page = doc.getPage(n-1);
      const source = await r.pdf.getPage(+n);
      const vp = source.getViewport({scale:1});
      const w = canvas.width = Math.min(2000, Math.floor(Math.sqrt(5500000*vp.width/vp.height)));
      const h = canvas.height = Math.round(w * vp.height / vp.width);
      const ctx = canvas.getContext('2d');
      for (const a of items) {
        if (a.t === 'ink') {
          drawReaderInkStroke(ctx,a,w,h);
          continue;
        }
        const size = Math.round(w/52);
        ctx.font = `${size}px sans-serif`;
        const lines = [''];
        for (const char of a.text) {
          if (char === '\n' || ctx.measureText(lines.at(-1)+char).width > w*.46) lines.push('');
          if (char !== '\n') lines[lines.length-1] += char;
        }
        const width = Math.max(...lines.map(l=>ctx.measureText(l).width)) + size;
        const height = size*(lines.length*1.25+0.6);
        const x = Math.min(w-width,a.x*w), y = Math.max(0,Math.min(h-height,a.y*h));
        ctx.fillStyle = a.c;
        ctx.fillRect(x,y,width,height);
        ctx.fillStyle = '#1c2024';
        lines.forEach((line,i)=>ctx.fillText(line,x+size/2,y+size*(1.2+i*1.25)));
      }
      const png = await new Promise(resolve=>canvas.toBlob(resolve));
      const image = await doc.embedPng(await png.arrayBuffer());
      const [x,y] = vp.convertToPdfPoint(0,vp.height);
      page.drawImage(image,{x,y,width:vp.width,height:vp.height,rotate:PDFLib.degrees(vp.rotation)});
      await image.embed();
      if (!r.rendered.has(+n)) source.cleanup();
    }
    canvas.width = canvas.height = 0;
    await downloadReaderFile(new Blob([await doc.save()], {type:'application/pdf'}), r.book.file.replace(/\.pdf$/i,'-批注.pdf'));
    showToast('批注 PDF 已生成');
  } finally {
    r.exporting = false;
  }
}
