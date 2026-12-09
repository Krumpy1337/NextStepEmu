'use strict';

(() => {
  function load(key, fallback, valid, status) {
    try {
      const saved = workspaceStorage.getItem(key);
      if (saved === null) return { value: fallback, writable: true };
      const value = JSON.parse(saved);
      if (!valid(value)) throw new Error('Invalid saved data');
      return { value, writable: true };
    } catch (error) {
      console.error(`Unable to load ${key}:`, error);
      status.textContent = 'Saved data unavailable; changes will not be saved.';
      return { value: fallback, writable: false };
    }
  }
  function save(key, state, status) {
    if (!state.writable) return;
    try {
      workspaceStorage.setItem(key, JSON.stringify(state.value));
      status.textContent = 'Saved locally';
    } catch (error) {
      console.error(`Unable to save ${key}:`, error);
      status.textContent = 'Unable to save in this browser.';
    }
  }

  const writerStatus = document.getElementById('writer-status');
  const writer = document.getElementById('writer-text');
  const documentState = load('nextstep-office-document', '', value => typeof value === 'string', writerStatus);
  writer.value = documentState.value;
  function updateWriterCount() {
    const words = writer.value.trim() ? writer.value.trim().split(/\s+/).length : 0;
    document.getElementById('writer-count').textContent = `${words} ${words === 1 ? 'word' : 'words'}`;
  }
  writer.addEventListener('input', () => {
    documentState.value = writer.value;
    save('nextstep-office-document', documentState, writerStatus);
    updateWriterCount();
  });
  document.getElementById('writer-download').addEventListener('click', () => {
    const link = document.createElement('a');
    const url = URL.createObjectURL(new Blob([writer.value], { type: 'text/plain;charset=utf-8' }));
    link.href = url;
    link.download = 'document.txt';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  updateWriterCount();

  const columns = 8;
  const rows = 10;
  const sheetStatus = document.getElementById('sheet-status');
  const sheet = load('nextstep-office-sheet', Array(columns * rows).fill(''),
    value => Array.isArray(value) && value.length === columns * rows && value.every(cell => typeof cell === 'string'), sheetStatus);
  const table = document.getElementById('sheet-table');
  const cells = [];

  class FormulaError extends Error {}
  function cellValue(index, visited) {
    if (visited.has(index)) throw new FormulaError('#CYCLE!');
    const raw = sheet.value[index].trim();
    if (!raw.startsWith('=')) {
      const number = Number(raw);
      return Number.isFinite(number) ? number : 0;
    }
    visited.add(index);
    try {
      const source = raw.slice(1).replace(/\s+/g, '');
      const pattern = /(?:\d+(?:\.\d*)?|\.\d+)|(?:[A-Za-z]+[1-9]\d*)|[()+\-*/]/y;
      const parts = [];
      let offset = 0;
      while (offset < source.length) {
        pattern.lastIndex = offset;
        const match = pattern.exec(source);
        if (!match) throw new FormulaError('#ERROR!');
        parts.push(match[0]);
        offset = pattern.lastIndex;
      }
      let position = 0;
      function primary() {
        const token = parts[position++];
        if (token === '+' || token === '-') return token === '-' ? -primary() : primary();
        if (token === '(') {
          const value = expression();
          if (parts[position++] !== ')') throw new FormulaError('#ERROR!');
          return value;
        }
        if (token && /^[A-Za-z]+[1-9]\d*$/.test(token)) {
          const match = /^([A-Za-z]+)([1-9]\d*)$/.exec(token);
          const column = match[1].toUpperCase().charCodeAt(0) - 65;
          const row = Number(match[2]) - 1;
          if (match[1].length !== 1 || column < 0 || column >= columns || row >= rows) throw new FormulaError('#REF!');
          return cellValue(row * columns + column, visited);
        }
        if (!token || !/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(token)) throw new FormulaError('#ERROR!');
        return Number(token);
      }
      function product() {
        let value = primary();
        while (parts[position] === '*' || parts[position] === '/') {
          const operator = parts[position++];
          const right = primary();
          if (operator === '/' && right === 0) throw new FormulaError('#DIV/0!');
          value = operator === '*' ? value * right : value / right;
        }
        return value;
      }
      function expression() {
        let value = product();
        while (parts[position] === '+' || parts[position] === '-') {
          const operator = parts[position++];
          const right = product();
          value = operator === '+' ? value + right : value - right;
        }
        return value;
      }
      const result = expression();
      if (position !== parts.length || !Number.isFinite(result)) throw new FormulaError('#ERROR!');
      return result;
    } finally {
      visited.delete(index);
    }
  }
  function display(index) {
    const raw = sheet.value[index];
    if (!raw.trim().startsWith('=')) return raw;
    try { return String(Number(cellValue(index, new Set()).toPrecision(12))); }
    catch (error) {
      if (error instanceof FormulaError) return error.message;
      throw error;
    }
  }
  function refreshSheet() {
    cells.forEach((cell, index) => {
      if (document.activeElement !== cell) cell.value = display(index);
    });
  }
  const header = document.createElement('tr');
  header.append(document.createElement('th'));
  for (let column = 0; column < columns; column++) {
    const heading = document.createElement('th');
    heading.textContent = String.fromCharCode(65 + column);
    header.append(heading);
  }
  table.append(header);
  for (let row = 0; row < rows; row++) {
    const tr = document.createElement('tr');
    const heading = document.createElement('th');
    heading.textContent = String(row + 1);
    tr.append(heading);
    for (let column = 0; column < columns; column++) {
      const index = row * columns + column;
      const td = document.createElement('td');
      const field = document.createElement('input');
      field.setAttribute('aria-label', `Cell ${String.fromCharCode(65 + column)}${row + 1}`);
      field.addEventListener('focus', () => { field.value = sheet.value[index]; });
      field.addEventListener('input', () => {
        sheet.value[index] = field.value;
        save('nextstep-office-sheet', sheet, sheetStatus);
        refreshSheet();
      });
      field.addEventListener('blur', refreshSheet);
      cells.push(field);
      td.append(field);
      tr.append(td);
    }
    table.append(tr);
  }
  refreshSheet();

  const slideStatus = document.getElementById('slide-status');
  const slideState = load('nextstep-office-slides', [{ title: 'Untitled presentation', body: 'Your first slide' }],
    value => Array.isArray(value) && value.length > 0 && value.every(slide => slide && typeof slide.title === 'string' && typeof slide.body === 'string'), slideStatus);
  const title = document.getElementById('slide-title');
  const body = document.getElementById('slide-body');
  let slideIndex = 0;
  function renderSlide() {
    const slide = slideState.value[slideIndex];
    title.value = slide.title;
    body.value = slide.body;
    document.getElementById('slide-preview-title').textContent = slide.title;
    document.getElementById('slide-preview-body').textContent = slide.body;
    document.getElementById('slide-counter').textContent = `${slideIndex + 1} / ${slideState.value.length}`;
    document.getElementById('slide-prev').disabled = slideIndex === 0;
    document.getElementById('slide-next').disabled = slideIndex === slideState.value.length - 1;
    document.getElementById('slide-delete').disabled = slideState.value.length === 1;
  }
  function updateSlide() {
    slideState.value[slideIndex] = { title: title.value, body: body.value };
    save('nextstep-office-slides', slideState, slideStatus);
    document.getElementById('slide-preview-title').textContent = title.value;
    document.getElementById('slide-preview-body').textContent = body.value;
  }
  title.addEventListener('input', updateSlide);
  body.addEventListener('input', updateSlide);
  document.getElementById('slide-prev').addEventListener('click', () => { if (slideIndex > 0) { slideIndex--; renderSlide(); } });
  document.getElementById('slide-next').addEventListener('click', () => { if (slideIndex < slideState.value.length - 1) { slideIndex++; renderSlide(); } });
  document.getElementById('slide-add').addEventListener('click', () => {
    slideState.value.push({ title: 'New slide', body: '' });
    slideIndex = slideState.value.length - 1;
    save('nextstep-office-slides', slideState, slideStatus);
    renderSlide();
  });
  document.getElementById('slide-delete').addEventListener('click', () => {
    if (slideState.value.length <= 1) return;
    slideState.value.splice(slideIndex, 1);
    slideIndex = Math.min(slideIndex, slideState.value.length - 1);
    save('nextstep-office-slides', slideState, slideStatus);
    renderSlide();
  });
  window.officeActions = {
    writer() { documentState.value = writer.value; save('nextstep-office-document', documentState, writerStatus); },
    sheet() { save('nextstep-office-sheet', sheet, sheetStatus); },
    slides() { save('nextstep-office-slides', slideState, slideStatus); }
  };
  renderSlide();
})();
