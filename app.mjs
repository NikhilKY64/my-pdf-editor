const $ = id => document.getElementById(id);
const status = message => { $('status').textContent = message; };
const cdn = 'https://cdn.jsdelivr.net/npm/';
let libraries, ocrLibrary, doc, bytes, name, index = 0, tab = 'edit';
let selected = [], history = [], pdf, viewport, drag, busy = false;
let organizeMode = 'batch';
let pendingEditAction;

function script(path, global) {
  return new Promise((resolve, reject) => {
    const element = document.createElement('script');
    element.src = cdn + path;
    element.onload = () => window[global] ? resolve(window[global]) : reject(Error('A PDF library failed to load.'));
    element.onerror = () => { element.remove(); reject(Error('Could not load a PDF library. Check your internet connection and retry.')); };
    document.head.append(element);
  });
}
function engines() {
  libraries ??= Promise.all([
    import(cdn + 'pdfjs-dist@4.10.38/build/pdf.min.mjs').then(engine => {
      engine.GlobalWorkerOptions.workerSrc = cdn + 'pdfjs-dist@4.10.38/build/pdf.worker.min.mjs';
      return engine;
    }),
    script('pdf-lib@1.17.1/dist/pdf-lib.min.js', 'PDFLib')
  ]).catch(error => { libraries = null; throw error; });
  return libraries;
}

async function run(job) {
  if (busy) return;
  busy = true;
  $('workspace').setAttribute('aria-busy', 'true');
  status('');
  try { return await job(); }
  catch (error) { status(error.message || String(error)); }
  finally { busy = false; $('workspace').removeAttribute('aria-busy'); }
}
function on(id, job) { $(id).onclick = () => run(job); }
function download(data, filename, type) {
  const url = URL.createObjectURL(new Blob([data], {type}));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
async function zipDownload(files, filename) {
  const zip = await script('fflate@0.8.2/umd/index.js','fflate');
  download(zip.zipSync(files, {level: 0}), filename, 'application/zip');
}
async function adopt(next, nextBytes) {
  const [engine] = await engines();
  const parsed = await engine.getDocument({
    data: nextBytes.slice(),
    cMapUrl: cdn + 'pdfjs-dist@4.10.38/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: cdn + 'pdfjs-dist@4.10.38/standard_fonts/',
    isEvalSupported: false
  }).promise;
  const old = pdf;
  doc = next;
  bytes = nextBytes;
  pdf = parsed;
  if (old) await old.destroy();
}
async function edit(change, newIndex = index, newSelection = selected) {
  const [, lib] = await engines();
  const next = await lib.PDFDocument.load(bytes);
  await change(next, lib);
  const previous = {bytes, index, selected: [...selected]};
  await adopt(next, await next.save());
  history.push(previous);
  index = Math.min(newIndex, doc.getPageCount() - 1);
  selected = newSelection;
  await refresh();
}
async function load(file) {
  if (!file) return;
  if (history.length && !confirm('Open a different PDF and clear the current editing history?')) return;
  status('Opening PDF…');
  const [,lib] = await engines();
  const original = new Uint8Array(await file.arrayBuffer());
  const next = await lib.PDFDocument.load(original);
  if (!next.getPageCount()) throw Error('This PDF has no pages.');
  await adopt(next, original);
  name = file.name.replace(/\.pdf$/i, '');
  index = 0;
  history = [];
  selected = [];
  $('filename').textContent = file.name;
  $('filename').title = file.name;
  $('welcome').hidden = true;
  $('workspace').hidden = false;
  await refresh();
  status('');
  return true;
}
async function openFile(file) {
  if (!await run(() => load(file))) return;
  if (pendingEditAction) {
    const action = pendingEditAction;
    pendingEditAction = undefined;
    $(action).click();
  }
}
for (const id of ['upload','open']) $(id).onclick = () => { if (!busy) $('input').click(); };
$('input').onchange = event => {
  const [file] = event.target.files;
  event.target.value = '';
  openFile(file);
};
for (const id of ['dragenter','dragover','dragleave','drop']) $('drop').addEventListener(id, event => {
  event.preventDefault();
  $('drop').classList.toggle('active', id === 'dragenter' || id === 'dragover');
  if (id === 'drop') openFile(event.dataTransfer.files[0]);
});
function showTab(value) {
  return run(async () => {
    tab = value;
    await refresh();
    return true;
  });
}
for (const button of $('tabs').children) button.onclick = () => showTab(button.dataset.tab);

const toolsMenu = $('toolsMenu');
const toolsSummary = toolsMenu.querySelector('summary');
const cards = document.querySelectorAll('.tool-card');
document.addEventListener('click', event => {
  if (!toolsMenu.contains(event.target)) toolsMenu.open = false;
});
toolsMenu.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || !toolsMenu.open) return;
  toolsMenu.open = false;
  toolsSummary.focus();
});
for (const button of document.querySelectorAll('[data-destination]')) {
  button.onclick = async () => {
    if (busy) return;
    const {destination, editTool, editAction} = button.dataset;
    toolsMenu.open = false;
    if (editTool) selectTool(editTool);
    if (doc) {
      toolsSummary.focus();
      if (await showTab(destination) && editAction) $(editAction).click();
      return;
    }
    tab = destination;
    pendingEditAction = editAction;
    for (const card of cards) card.setAttribute('aria-pressed', card.dataset.destination === tab);
    $('uploadHeading').textContent = button.querySelector('strong')?.textContent ?? button.textContent.trim();
    $('upload').focus();
  };
}
on('save', () => download(bytes, name + '-edited.pdf', 'application/pdf'));
on('undo', async () => {
  const [,lib] = await engines();
  const previous = history.at(-1);
  if (!previous) return;
  await adopt(await lib.PDFDocument.load(previous.bytes), previous.bytes);
  history.pop();
  index = previous.index;
  selected = previous.selected;
  await refresh();
});

async function render(pageIndex, canvas, scale, maxPixels = 16000000) {
  const page = await pdf.getPage(pageIndex + 1);
  const base = page.getViewport({scale: 1});
  const view = page.getViewport({scale: Math.min(scale, Math.sqrt(maxPixels / (base.width * base.height)))});
  canvas.width = Math.ceil(view.width);
  canvas.height = Math.ceil(view.height);
  await page.render({canvasContext: canvas.getContext('2d', {alpha: false}), viewport: view, annotationMode: 1}).promise;
  return view;
}
async function refresh() {
  for (const button of $('tabs').children) {
    const active = button.dataset.tab === tab;
    button.setAttribute('aria-pressed', active);
    $(button.dataset.tab).hidden = !active;
  }
  if (!doc) return;
  const total = doc.getPageCount();
  const size = bytes.length >= 1024 * 1024
    ? (bytes.length / (1024 * 1024)).toFixed(1) + ' MB'
    : Math.max(1, Math.round(bytes.length / 1024)) + ' KB';
  $('documentMeta').textContent = total + (total === 1 ? ' page' : ' pages') + ' · ' + size;
  $('undo').disabled = !history.length;
  if (tab === 'organize') await grid();
  if (tab !== 'edit') return;
  $('prev').disabled = index <= 0;
  $('next').disabled = index >= total - 1;
  $('pageLabel').textContent = 'Page ' + (index + 1) + ' of ' + total;
  viewport = await render(index, $('page'), 1.5);
  $('overlay').width = $('page').width;
  $('overlay').height = $('page').height;
  $('sheet').style.setProperty('--page-width', viewport.width + 'px');
}
on('prev', async () => { index--; await refresh(); });
on('next', async () => { index++; await refresh(); });

function pageRange(value, total) {
  if (!value.trim()) return Array.from({length:total}, (_, i) => i);
  const result = new Set();
  for (const part of value.split(',')) {
    const match = /^(\d+)(?:\s*[-–]\s*(\d+))?$/.exec(part.trim());
    if (!match) throw Error('Enter page numbers or ranges, such as 2–5, 8.');
    const start = Number(match[1]), end = Number(match[2] ?? start);
    if (start < 1 || end > total || start > end) throw Error('The page range must be within 1–' + total + '.');
    for (let i = start; i <= end; i++) result.add(i - 1);
  }
  return [...result];
}
function updateSelection() {
  const ordering = organizeMode === 'order';
  for (const button of $('modes').children) {
    button.setAttribute('aria-pressed', button.dataset.mode === organizeMode);
  }
  $('batch').hidden = ordering;
  $('ordering').hidden = !ordering;
  $('selectionHint').textContent = ordering
    ? 'Select pages in the order you want them to appear at the front.'
    : 'Select page thumbnails to apply an action to all of them.';
  $('count').textContent = selected.length + ' selected';
  $('all').disabled = selected.length === doc.getPageCount();
  $('clear').disabled = !selected.length;
  for (const button of document.querySelectorAll('[data-selection]')) button.disabled = !selected.length;
  const ranks = new Map(selected.map((page, rank) => [page, rank + 1]));
  for (const button of $('grid').children) {
    const rank = ranks.get(Number(button.dataset.index));
    button.setAttribute('aria-pressed', rank !== undefined);
    button.lastChild.textContent = rank ? (ordering ? rank : '✓') : '';
    if (ordering && rank) button.setAttribute('aria-description', 'Position ' + rank + ' in selection order');
    else button.removeAttribute('aria-description');
  }
}
let gridObserver;
async function grid() {
  gridObserver?.disconnect();
  const source = pdf;
  gridObserver = new IntersectionObserver((entries, observer) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      observer.unobserve(entry.target);
      const i = Number(entry.target.dataset.index);
      source.getPage(i + 1).then(async page => {
        const base = page.getViewport({scale: 1});
        const view = page.getViewport({scale: Math.min(240 / base.width, 280 / base.height)});
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(view.width);
        canvas.height = Math.ceil(view.height);
        await page.render({canvasContext:canvas.getContext('2d'),viewport:view}).promise;
        entry.target.firstChild.replaceChildren(canvas);
      }).catch(() => {});
    }
  }, {rootMargin:'200px'});
  $('grid').replaceChildren();
  for (let i = 0; i < doc.getPageCount(); i++) {
    const button = document.createElement('button');
    button.className = 'thumb';
    button.dataset.index = i;
    const preview = document.createElement('span');
    preview.className = 'preview';
    preview.setAttribute('aria-hidden', 'true');
    const label = document.createElement('span');
    label.className = 'thumb-label';
    label.textContent = 'Page ' + (i + 1);
    const badge = document.createElement('span');
    badge.className = 'badge';
    badge.setAttribute('aria-hidden', 'true');
    button.append(preview, label, badge);
    button.onclick = () => {
      if (busy) return;
      selected = selected.includes(i) ? selected.filter(page => page !== i) : [...selected,i];
      updateSelection();
    };
    $('grid').append(button);
    gridObserver.observe(button);
  }
  updateSelection();
}
for (const button of $('modes').children) {
  button.onclick = () => run(() => {
    organizeMode = button.dataset.mode;
    updateSelection();
  });
}
on('all', () => { selected = [...new Set([...selected, ...doc.getPageIndices()])]; updateSelection(); });
on('clear', () => { selected = []; updateSelection(); });
$('rangeForm').onsubmit = event => {
  event.preventDefault();
  run(() => {
    selected = [...new Set([...selected, ...pageRange($('range').value, doc.getPageCount())])];
    updateSelection();
  });
};
for (const [key, angle] of [['left', -90], ['right', 90]]) on(key, () => edit((next, lib) => {
  for (const i of selected) {
    const page = next.getPage(i);
    page.setRotation(lib.degrees((page.getRotation().angle + angle + 360) % 360));
  }
}));
on('remove', () => {
  if (selected.length === doc.getPageCount()) throw Error('Keep at least one page in the PDF.');
  return edit(next => {
    for (const i of [...selected].sort((a,b) => b-a)) next.removePage(i);
  }, 0, []);
});
on('reorder', () => {
  const order = [...selected, ...doc.getPageIndices().filter(i => !selected.includes(i))];
  return edit(next => {
    const pages = next.getPages();
    for (let i = pages.length - 1; i >= 0; i--) next.removePage(i);
    for (const i of order) next.addPage(pages[i]);
  }, 0, []);
});
async function subset(indices) {
  const [,lib] = await engines();
  const next = await lib.PDFDocument.create();
  for (const page of await next.copyPages(doc, indices)) next.addPage(page);
  return next.save();
}
on('extract', async () => download(await subset([...selected].sort((a,b) => a-b)), name + '-extracted.pdf','application/pdf'));
on('split', async () => {
  const files = {};
  for (const i of doc.getPageIndices()) {
    status('Splitting page ' + (i+1) + ' of ' + doc.getPageCount() + '…');
    files['page-' + (i+1) + '.pdf'] = await subset([i]);
  }
  await zipDownload(files, name + '-split.zip');
  status('Split PDFs ready.');
});
$('merge').onclick = () => { if (!busy) $('mergeInput').click(); };
$('mergeInput').onchange = event => {
  const files = [...event.target.files];
  event.target.value = '';
  if (!files.length) return;
  run(() => edit(async (next, lib) => {
    for (const file of files) {
      const source = await lib.PDFDocument.load(await file.arrayBuffer());
      for (const page of await next.copyPages(source, source.getPageIndices())) next.addPage(page);
    }
  }));
};

const guidance = {
  text: 'Click the page to place text.',
  check: 'Click the page to place a checkmark.',
  ink: 'Draw on the page to add ink or sign by hand. Each stroke can be undone.',
  highlight: 'Drag across the area you want to highlight.',
  note: 'Click to place a PDF comment.',
  replace: 'Drag a box over the old wording. The editor covers it and adds new text in place. The original text remains in the PDF.'
};
let activeTool = 'text';
function selectTool(value) {
  activeTool = value;
  $('hint').textContent = guidance[value];
  $('sizeField').hidden = !['text','check','replace'].includes(value);
  $('tools').value = value;
}
$('tools').onchange = event => {
  if (busy) event.target.value = activeTool;
  else selectTool(event.target.value);
};
selectTool(activeTool);
function ask(title, label, initial = '') {
  $('promptTitle').textContent = title;
  $('promptLabel').textContent = label;
  $('promptValue').value = initial;
  $('dialog').returnValue = '';
  $('dialog').showModal();
  $('promptValue').select();
  return new Promise(resolve => {
    $('dialog').addEventListener('close', () => resolve($('dialog').returnValue === 'ok' ? $('promptValue').value.trim() : null), {once:true});
  });
}
const overlay = $('overlay');
function point(event) {
  const rect = overlay.getBoundingClientRect();
  return [
    Math.max(0, Math.min(viewport.width, (event.clientX - rect.left) * viewport.width / rect.width)),
    Math.max(0, Math.min(viewport.height, (event.clientY - rect.top) * viewport.height / rect.height))
  ];
}
function box(start, finish) {
  return [Math.min(start[0],finish[0]), Math.min(start[1],finish[1]),
    Math.abs(start[0]-finish[0]), Math.abs(start[1]-finish[1])];
}
overlay.onpointerdown = event => {
  if (busy || drag || event.button !== 0 || !viewport) return;
  overlay.setPointerCapture(event.pointerId);
  drag = {id:event.pointerId, points:[point(event)], tool:activeTool};
};
overlay.onpointermove = event => {
  if (drag?.id !== event.pointerId) return;
  drag.points.push(point(event));
  const context = overlay.getContext('2d');
  context.clearRect(0,0,overlay.width,overlay.height);
  if (drag.tool === 'ink') {
    context.beginPath();
    context.moveTo(...drag.points[0]);
    for (const item of drag.points.slice(1)) context.lineTo(...item);
    context.strokeStyle = '#132c56';
    context.lineWidth = 2.5;
    context.stroke();
  } else if (['highlight','replace'].includes(drag.tool)) {
    context.fillStyle = '#ffdc3577';
    context.fillRect(...box(drag.points[0], drag.points.at(-1)));
  }
};
function clearDrag() {
  drag = null;
  overlay.getContext('2d').clearRect(0,0,overlay.width,overlay.height);
}
overlay.onpointercancel = clearDrag;
overlay.onpointerup = event => {
  if (drag?.id !== event.pointerId) return;
  const {tool,points} = drag;
  points.push(point(event));
  clearDrag();
  run(() => mark(tool, points));
};

async function mark(tool, points) {
  const size = Math.max(6, Math.min(120, Number($('size').value) || 16));
  const [x,y] = points[0];
  const [left,top,width,height] = box(points[0], points.at(-1));
  if (['replace','highlight'].includes(tool) && (width < 3 || height < 3)) {
    throw Error('Drag to select an area on the page.');
  }
  const text = ['text','replace','note'].includes(tool) ? await ask(
    {text:'Add text',replace:'Replace wording',note:'Add comment'}[tool], 'Text'
  ) : '';
  if (text === null || (['text','replace','note'].includes(tool) && !text)) return;
  const view = viewport;
  const coords = (px,py) => view.convertToPdfPoint(px,py);
  const xy = (px,py) => {
    const [x,y] = coords(px,py);
    return {x,y};
  };
  await edit(async (next,lib) => {
    const page = next.getPage(index);
    const color = lib.rgb(.075,.17,.34);
    const angle = page.getRotation().angle;
    if (tool === 'ink' || tool === 'check') {
      const line = tool === 'ink' ? points : [[x,y],[x+size*.27,y+size*.27],[x+size*.83,y-size*.42]];
      for (let i=1; i<line.length; i++) {
        const [a,b] = [line[i-1],line[i]];
        if (a[0] === b[0] && a[1] === b[1]) continue;
        page.drawLine({start:xy(...a),end:xy(...b),color,thickness:tool === 'ink' ? 1.6 : 2.2});
      }
    } else if (tool === 'note') {
      const [a,b] = [coords(x,y), coords(x+24,y+24)];
      const note = next.context.obj({
        Type:'Annot', Subtype:'Text', Name:'Comment', F:4,
        Rect:[Math.min(a[0],b[0]),Math.min(a[1],b[1]),Math.max(a[0],b[0]),Math.max(a[1],b[1])],
        Contents:lib.PDFHexString.fromText(text)
      });
      page.node.addAnnot(next.context.register(note));
    } else {
      if (tool === 'replace' || tool === 'highlight') {
        const a = coords(left,top), b = coords(left+width,top+height);
        page.drawRectangle({x:Math.min(a[0],b[0]),y:Math.min(a[1],b[1]),width:Math.abs(a[0]-b[0]),height:Math.abs(a[1]-b[1]),
          color:tool === 'replace' ? lib.rgb(1,1,1) : lib.rgb(1,.86,.1), opacity:tool === 'replace' ? 1 : .37});
      }
      if (tool === 'replace' || tool === 'text') {
        const font = await next.embedFont(lib.StandardFonts.Helvetica);
        const fontSize = tool === 'replace' ? Math.min(size, height / view.scale * .85) : size;
        if (tool === 'replace' && font.widthOfTextAtSize(text,fontSize) > width / view.scale) {
          throw Error('The replacement is wider than the box. Reduce the font size or select a wider area.');
        }
        page.drawText(text,{...(tool === 'replace' ? xy(left,top+fontSize*view.scale) : xy(x,y)),
          size:fontSize,font,color,rotate:lib.degrees(angle)});
      }
    }
  });
}
on('numbers', async () => {
  const value = await ask('Add page numbers', 'Starting number', '1');
  if (value === null) return;
  if (!/^\d{1,7}$/.test(value)) throw Error('Enter a starting number from 0 to 9999999.');
  await edit(async (next,lib) => {
    const font = await next.embedFont(lib.StandardFonts.Helvetica);
    for (const i of next.getPageIndices()) {
      const view = (await pdf.getPage(i + 1)).getViewport({scale:1});
      const label = String(Number(value) + i);
      const [x,y] = view.convertToPdfPoint((view.width-font.widthOfTextAtSize(label,11))/2, view.height-18);
      const page = next.getPage(i);
      page.drawText(label,{x,y,size:11,font,rotate:page.getRotation()});
    }
  });
  status('Page numbers added at the bottom center.');
});

function imageBlob(canvas, mime, quality) {
  return new Promise((resolve,reject) => canvas.toBlob(
    blob => blob ? resolve(blob) : reject(Error('Could not encode this page as an image.')), mime, quality));
}
on('ocr', async () => {
  status('Loading English text recognition…');
  ocrLibrary ??= script('tesseract.js@5.1.1/dist/tesseract.min.js','Tesseract').catch(error => {ocrLibrary = null; throw error;});
  const tess = await ocrLibrary;
  const canvas = document.createElement('canvas');
  const view = await render(index,canvas,2);
  const worker = await tess.createWorker('eng', 1, {
    workerPath:cdn+'tesseract.js@5.1.1/dist/worker.min.js',
    logger: message => status(message.status + ' ' + Math.round(message.progress*100) + '%')
  });
  let result;
  try { ({data:result} = await worker.recognize(canvas)); }
  finally { await worker.terminate(); }
  if (!result.words?.length) throw Error('No English text was recognized on this page.');
  await edit(async (next,lib) => {
    const font = await next.embedFont(lib.StandardFonts.Helvetica);
    const page = next.getPage(index);
    for (const word of result.words) {
      const text = word.text.replace(/[^\x20-\x7e]/g,'');
      if (!text) continue;
      const {x0,y0,x1,y1} = word.bbox;
      const [x,y] = view.convertToPdfPoint(x0,y1);
      const height = (y1-y0)/view.scale;
      const fitted = (x1-x0)/(view.scale*font.widthOfTextAtSize(text,1));
      page.drawText(text,{x,y,size:Math.max(1,Math.min(height,fitted)),font,opacity:0,rotate:page.getRotation()});
    }
  });
  status('Searchable English OCR text added to this page.');
});

$('level').onchange = () => {
  $('compressHint').textContent = $('level').value === 'lossless'
    ? 'Lossless compression keeps the document searchable and editable.'
    : 'This level converts pages to JPEG images. Text search, links and editable fields are lost.';
};
on('compressGo', async () => {
  const [,lib] = await engines();
  const level = $('level').value;
  const raster = level !== 'lossless';
  const next = raster ? await lib.PDFDocument.create() : await lib.PDFDocument.load(bytes);
  if (raster) {
    const canvas = document.createElement('canvas');
    for (const i of doc.getPageIndices()) {
      status('Compressing page ' + (i+1) + ' of ' + doc.getPageCount() + '…');
      const scale = level === 'balanced' ? 2 : 96/72;
      const view = await render(i,canvas,scale);
      const blob = await imageBlob(canvas,'image/jpeg',level === 'balanced' ? .72 : .42);
      const jpg = await next.embedJpg(await blob.arrayBuffer());
      const width = view.width / view.scale, height = view.height / view.scale;
      next.addPage([width,height]).drawImage(jpg,{x:0,y:0,width,height});
    }
  }
  const result = await next.save({useObjectStreams:true,updateFieldAppearances:false});
  const smaller = result.length < bytes.length;
  download(smaller || raster ? result : bytes,name + '-compressed.pdf','application/pdf');
  const percent = Math.round((1-result.length/bytes.length)*100);
  status(smaller ? 'PDF is ' + percent + '% smaller.' : raster
    ? 'This raster export did not reduce the file size.' : 'The current PDF was already as small as this lossless pass could make it.');
});
on('exportGo', async () => {
  const pages = pageRange($('exportRange').value, doc.getPageCount());
  const png = $('format').value === 'PNG';
  const mime = png ? 'image/png' : 'image/jpeg';
  const ext = png ? 'png' : 'jpg';
  const canvas = document.createElement('canvas');
  const files = {};
  for (const i of pages) {
    status('Rendering page ' + (i+1) + '…');
    await render(i,canvas,Number($('dpi').value)/72);
    const blob = await imageBlob(canvas,mime,.9);
    const filename = name + '-page-' + (i+1) + '.' + ext;
    if (pages.length === 1) download(blob,filename,mime);
    else files[filename] = new Uint8Array(await blob.arrayBuffer());
  }
  if (pages.length > 1) await zipDownload(files,name + '-' + ext + '.zip');
  status('Image export ready.');
});
