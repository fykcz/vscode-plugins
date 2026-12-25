// The page of the preview panel. Click shows the neighborhood of a table, double click opens its definition.
(() => {
  const vscode = acquireVsCodeApi();
  const byId = id => document.getElementById(id);
  const picture = byId('picture');
  const DOUBLE_CLICK_MS = 250;
  const DRAG_PX = 4;

  let key;
  let svg;
  let size = { width: 1, height: 1 };
  let zoom = 1;

  function setZoom(value, x = picture.clientWidth / 2, y = picture.clientHeight / 2) {
    if (!svg) return;
    const next = Math.min(8, Math.max(0.05, value));
    // The point under the cursor stays in place.
    const left = (picture.scrollLeft + x) / zoom;
    const top = (picture.scrollTop + y) / zoom;
    zoom = next;
    svg.style.width = `${size.width * zoom}px`;
    svg.style.height = `${size.height * zoom}px`;
    picture.scrollLeft = left * zoom - x;
    picture.scrollTop = top * zoom - y;
  }

  function fit() {
    setZoom(Math.min(1, picture.clientWidth / size.width, picture.clientHeight / size.height));
  }

  function showPicture(message) {
    picture.innerHTML = message.svg;
    svg = picture.querySelector('svg');
    const box = svg.viewBox.baseVal;
    size = { width: box.width, height: box.height };
    byId('title').textContent = message.title;
    byId('back').disabled = !message.canGoBack;
    // A refresh of the same picture keeps the zoom and position.
    if (key === message.key) setZoom(zoom);
    else fit();
    key = message.key;
    for (const table of picture.querySelectorAll('[data-table]')) {
      const title = document.createElementNS('http://www.w3.org/2000/svg', 'title');
      title.textContent = `${table.dataset.table}\nClick: neighborhood, double click: open D2`;
      table.prepend(title);
    }
    vscode.postMessage({ type: 'rendered', tables: picture.querySelectorAll('[data-table]').length });
  }

  window.addEventListener('message', ({ data }) => {
    byId('status').textContent = data.type === 'busy' ? 'Rendering…' : '';
    if (data.type === 'busy') return;
    byId('error').hidden = data.type !== 'error';
    byId('error').textContent = data.type === 'error' ? data.message : '';
    if (data.type === 'picture') showPicture(data);
  });

  let drag;
  let moved = false;
  picture.addEventListener('mousedown', event => {
    if (event.button !== 0) return;
    moved = false;
    drag = { x: event.clientX, y: event.clientY, left: picture.scrollLeft, top: picture.scrollTop };
  });
  window.addEventListener('mousemove', event => {
    if (!drag) return;
    const x = event.clientX - drag.x;
    const y = event.clientY - drag.y;
    if (!moved && Math.hypot(x, y) < DRAG_PX) return;
    moved = true;
    picture.classList.add('dragging');
    picture.scrollLeft = drag.left - x;
    picture.scrollTop = drag.top - y;
  });
  window.addEventListener('mouseup', () => {
    drag = undefined;
    picture.classList.remove('dragging');
  });

  let clickTimer;
  picture.addEventListener('click', event => {
    const table = event.target.closest('[data-table]')?.dataset.table;
    if (!table || moved) return;
    clearTimeout(clickTimer);
    // A double click starts with a click, so the reaction has to wait.
    if (event.detail > 1) vscode.postMessage({ type: 'open', table });
    else clickTimer = setTimeout(() => vscode.postMessage({ type: 'show', table }), DOUBLE_CLICK_MS);
  });

  picture.addEventListener('wheel', event => {
    if (!event.ctrlKey) return;
    event.preventDefault();
    const box = picture.getBoundingClientRect();
    setZoom(zoom * Math.exp(-event.deltaY / 400), event.clientX - box.left, event.clientY - box.top);
  }, { passive: false });

  byId('back').addEventListener('click', () => vscode.postMessage({ type: 'back' }));
  byId('in').addEventListener('click', () => setZoom(zoom * 1.25));
  byId('out').addEventListener('click', () => setZoom(zoom / 1.25));
  byId('fit').addEventListener('click', fit);

  vscode.postMessage({ type: 'ready' });
})();
