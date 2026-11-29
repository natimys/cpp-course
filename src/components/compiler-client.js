import * as monaco from 'monaco-editor';
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker';

self.MonacoEnvironment = { getWorker: () => new EditorWorker() };

const base = `${import.meta.env.BASE_URL.replace(/\/+$/, '')}/`;
const assetUrl = (path) => new URL(`${base}${path}`, window.location.origin);
const clangdWorkerUrl = assetUrl('lsp/clangd-worker.js');
const wasmUrl = assetUrl('lsp/clangd.wasm').href;
const compilerWorkerUrl = assetUrl('cpp-compiler/clang-worker.mjs');

function lspRange(range) {
  return new monaco.Range(range.start.line + 1, range.start.character + 1, range.end.line + 1, range.end.character + 1);
}
function markup(value) {
  if (Array.isArray(value)) return value.map(markup).filter(Boolean).join('\n\n');
  return typeof value === 'string' ? value : value?.value ?? '';
}
function completionKind(kind) {
  const names = ['Text', 'Method', 'Function', 'Constructor', 'Field', 'Variable', 'Class', 'Interface', 'Module', 'Property', 'Unit', 'Value', 'Enum', 'Keyword', 'Snippet', 'Color', 'File', 'Reference', 'Folder', 'EnumMember', 'Constant', 'Struct', 'Event', 'Operator', 'TypeParameter'];
  return monaco.languages.CompletionItemKind[names[(kind ?? 1) - 1]] ?? monaco.languages.CompletionItemKind.Text;
}

function mount(section) {
  if (section.dataset.mounted === 'true') return;
  const editorHost = section.querySelector(`#${CSS.escape(section.dataset.editorId)}`);
  const initialCode = section.querySelector('.initial-code');
  const status = section.querySelector('.status');
  const problems = section.querySelector('.problems');
  const log = section.querySelector('.clangd-log');
  const runButton = section.querySelector('.run');
  const stopButton = section.querySelector('.stop');
  const runStatus = section.querySelector('.run-status');
  const stdin = section.querySelector('.stdin');
  const stdinToggle = section.querySelector('.stdin-toggle');
  const stdinPanel = section.querySelector('.stdin-panel');
  const output = section.querySelector('.output');
  if (!editorHost || !initialCode || !status || !problems || !log || !runButton || !stopButton || !runStatus || !stdin || !stdinToggle || !stdinPanel || !output) return;
  section.dataset.mounted = 'true';
  stdinToggle.addEventListener('click', () => {
    stdinPanel.hidden = !stdinPanel.hidden;
    stdinToggle.setAttribute('aria-expanded', String(!stdinPanel.hidden));
    if (!stdinPanel.hidden) stdin.focus();
  });
  const instance = section.dataset.instance;
  const model = monaco.editor.createModel(initialCode.value, 'cpp', monaco.Uri.parse(`file:///home/web_user/${instance}.cpp`));
  const editor = monaco.editor.create(editorHost, {
    model, automaticLayout: true, minimap: { enabled: false }, tabSize: 4,
    scrollBeyondLastLine: false, fontSize: 14, ariaLabel: 'Исходный код C++',
    theme: document.documentElement.dataset.theme === 'light' ? 'vs' : 'vs-dark',
  });

  let disposed = false;
  let ready = false;
  let version = 1;
  let requestId = 0;
  let clangdWorker;
  let startupTimer;
  const pending = new Map();
  const write = (message) => clangdWorker?.postMessage({ kind: 'lsp', message });
  const notify = (method, params) => write({ jsonrpc: '2.0', method, params });
  function send(method, params) {
    return new Promise((resolve, reject) => {
      if (disposed || !clangdWorker) { reject(new Error('clangd недоступен')); return; }
      const id = ++requestId;
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${method}: тайм-аут`)); }, 30000);
      pending.set(id, { resolve, reject, timer });
      write({ jsonrpc: '2.0', id, method, params });
    });
  }
  function fail(error) {
    if (disposed) return;
    clearTimeout(startupTimer);
    ready = false;
    status.dataset.state = 'error';
    status.textContent = `clangd не запустился: ${error.message}`;
    for (const item of pending.values()) { clearTimeout(item.timer); item.reject(error); }
    pending.clear();
    clangdWorker?.terminate();
    clangdWorker = undefined;
  }
  function handleLspMessage(message) {
    if (message.id !== undefined && !message.method && pending.has(message.id)) {
      const item = pending.get(message.id);
      pending.delete(message.id); clearTimeout(item.timer);
      if (message.error) item.reject(new Error(message.error.message)); else item.resolve(message.result);
    } else if (message.method === 'textDocument/publishDiagnostics' && message.params.uri === model.uri.toString()) {
      if (message.params.version != null && message.params.version < version) return;
      const diagnostics = message.params.diagnostics ?? [];
      monaco.editor.setModelMarkers(model, 'clangd', diagnostics.map((item) => ({
        severity: ({ 1: monaco.MarkerSeverity.Error, 2: monaco.MarkerSeverity.Warning, 3: monaco.MarkerSeverity.Info, 4: monaco.MarkerSeverity.Hint })[item.severity] ?? monaco.MarkerSeverity.Info,
        message: item.message, source: item.source ?? 'clangd',
        startLineNumber: item.range.start.line + 1, startColumn: item.range.start.character + 1,
        endLineNumber: item.range.end.line + 1, endColumn: item.range.end.character + 1,
      })));
      problems.replaceChildren();
      for (const item of diagnostics.slice(0, 40)) {
        const row = document.createElement('button');
        row.type = 'button'; row.className = 'problem'; row.dataset.severity = String(item.severity ?? 3);
        row.textContent = `${item.range.start.line + 1}:${item.range.start.character + 1} ${item.message}`;
        row.addEventListener('click', () => { editor.setPosition({ lineNumber: item.range.start.line + 1, column: item.range.start.character + 1 }); editor.focus(); });
        problems.append(row);
      }
      status.textContent = diagnostics.length ? `clangd: ${diagnostics.length} замечаний` : 'clangd подключён · ошибок нет';
    } else if (message.method === 'window/logMessage' || message.method === 'window/showMessage') {
      log.textContent += `${message.params.message}\n`;
    } else if (message.method && message.id !== undefined) {
      write({ jsonrpc: '2.0', id: message.id, result: null });
    }
  }
  const documentParams = (position) => ({ textDocument: { uri: model.uri.toString() }, position: { line: position.lineNumber - 1, character: position.column - 1 } });
  const providers = [
    monaco.languages.registerCompletionItemProvider('cpp', {
      triggerCharacters: ['.', '>', ':'],
      async provideCompletionItems(target, position) {
        if (target !== model || !ready) return { suggestions: [] };
        try {
          const result = await send('textDocument/completion', documentParams(position));
          const word = model.getWordUntilPosition(position);
          const defaultRange = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn);
          return { suggestions: (Array.isArray(result) ? result : result?.items ?? []).map((item) => ({
            label: item.label, kind: completionKind(item.kind),
            insertText: item.textEdit?.newText ?? item.insertText ?? item.label,
            range: item.textEdit?.range ? lspRange(item.textEdit.range) : defaultRange,
            additionalTextEdits: item.additionalTextEdits?.map((edit) => ({ range: lspRange(edit.range), text: edit.newText })),
            detail: item.detail, documentation: markup(item.documentation), sortText: item.sortText, filterText: item.filterText,
          })) };
        } catch { return { suggestions: [] }; }
      },
    }),
    monaco.languages.registerHoverProvider('cpp', {
      async provideHover(target, position) {
        if (target !== model || !ready) return null;
        try {
          const result = await send('textDocument/hover', documentParams(position));
          return result?.contents ? { contents: [{ value: markup(result.contents) }], ...(result.range && { range: lspRange(result.range) }) } : null;
        } catch { return null; }
      },
    }),
    monaco.languages.registerDefinitionProvider('cpp', {
      async provideDefinition(target, position) {
        if (target !== model || !ready) return null;
        try {
          const result = await send('textDocument/definition', documentParams(position));
          return (Array.isArray(result) ? result : result ? [result] : []).map((location) => ({
            uri: monaco.Uri.parse(location.uri ?? location.targetUri), range: lspRange(location.range ?? location.targetSelectionRange),
          }));
        } catch { return null; }
      },
    }),
  ];
  const changeListener = model.onDidChangeContent(() => {
    if (!ready) return;
    version += 1;
    notify('textDocument/didChange', { textDocument: { uri: model.uri.toString(), version }, contentChanges: [{ text: model.getValue() }] });
  });

  async function startClangd() {
    // The isolation service worker may still be registering and will reload the page.
    if (!self.crossOriginIsolated) await new Promise((resolve) => setTimeout(resolve, 3000));
    if (disposed) return;
    if (!self.crossOriginIsolated) { fail(new Error('требуется cross-origin isolation; запуск программы доступен без clangd')); return; }
    try {
      clangdWorker = new Worker(clangdWorkerUrl, { type: 'module', name: `clangd-${instance}` });
      startupTimer = setTimeout(() => fail(new Error('тайм-аут загрузки clangd')), 120000);
      clangdWorker.addEventListener('message', ({ data }) => {
        if (disposed) return;
        if (data.kind === 'lsp') handleLspMessage(data.message);
        else if (data.kind === 'state') status.textContent = data.message;
        else if (data.kind === 'error') fail(new Error(data.message));
        else if (data.kind === 'ready') {
          clearTimeout(startupTimer);
          status.textContent = 'Инициализирую clangd LSP…';
          void send('initialize', {
            processId: null, rootUri: 'file:///home/web_user', clientInfo: { name: 'C++ course', version: '1.0' },
            capabilities: { general: { positionEncodings: ['utf-16'] }, textDocument: { publishDiagnostics: { versionSupport: true }, completion: { completionItem: { snippetSupport: false } }, hover: { contentFormat: ['plaintext', 'markdown'] } } },
            workspaceFolders: [{ uri: 'file:///home/web_user', name: 'workspace' }],
          }).then(() => {
            if (disposed || !clangdWorker) return;
            notify('initialized', {});
            ready = true; status.dataset.state = 'ready'; status.textContent = 'clangd подключён · локальная диагностика включена';
            notify('textDocument/didOpen', { textDocument: { uri: model.uri.toString(), languageId: 'cpp', version, text: model.getValue() } });
          }).catch(fail);
        }
      });
      clangdWorker.addEventListener('error', (event) => fail(new Error(event.message || 'ошибка загрузки worker')));
      clangdWorker.postMessage({ kind: 'start', wasmUrl });
    } catch (error) { fail(error); }
  }
  void startClangd();

  let runWorker;
  let runTimer;
  function appendOutput(stream, text) {
    const span = document.createElement('span'); span.className = `stream-${stream}`; span.textContent = text;
    output.append(span); output.scrollTop = output.scrollHeight;
  }
  function finish(message) {
    clearTimeout(runTimer); runTimer = undefined;
    runWorker?.terminate(); runWorker = undefined;
    const restoreFocus = document.activeElement === stopButton;
    runButton.disabled = false; runButton.hidden = false;
    stopButton.disabled = true; stopButton.hidden = true; runStatus.textContent = message;
    if (restoreFocus) runButton.focus();
  }
  runButton.addEventListener('click', () => {
    if (runWorker || disposed) return;
    const moveFocus = document.activeElement === runButton;
    output.replaceChildren(); output.hidden = false;
    runButton.disabled = true; runButton.hidden = true;
    stopButton.disabled = false; stopButton.hidden = false; runStatus.textContent = 'Подготовка компилятора…';
    if (moveFocus) stopButton.focus();
    try {
      runWorker = new Worker(compilerWorkerUrl, { type: 'module', name: `cpp-run-${instance}` });
      runWorker.onmessage = ({ data }) => {
        if (data.type === 'output') appendOutput(data.stream, data.text);
        else if (data.type === 'status') {
          runStatus.textContent = ({ loading: 'Загрузка Clang…', busy: 'Компиляция…', ready: 'Программа выполняется…' })[data.status] ?? 'Работа…';
          if (data.status === 'ready') runTimer = setTimeout(() => { appendOutput('system', '\nОстановлено по тайм-ауту (10 секунд).\n'); finish('Время выполнения истекло'); }, 10000);
        } else if (data.type === 'done') finish(`Готово · код завершения ${data.exitCode}`);
      };
      runWorker.onerror = (event) => { appendOutput('stderr', `Ошибка запуска Web Worker: ${event.message}\n`); finish('Не удалось запустить компилятор'); };
      runWorker.postMessage({ type: 'run', language: 'cpp', code: model.getValue(), stdin: stdin.value });
    } catch (error) { appendOutput('stderr', `${error.message ?? String(error)}\n`); finish('Не удалось запустить компилятор'); }
  });
  stopButton.addEventListener('click', () => { if (runWorker) { appendOutput('system', '\nВыполнение остановлено.\n'); finish('Остановлено'); } });

  document.addEventListener('astro:before-swap', () => {
    disposed = true;
    if (ready) notify('textDocument/didClose', { textDocument: { uri: model.uri.toString() } });
    for (const item of pending.values()) { clearTimeout(item.timer); item.reject(new Error('Editor disposed')); }
    pending.clear(); clearTimeout(startupTimer); clearTimeout(runTimer); runWorker?.terminate(); clangdWorker?.terminate();
    providers.forEach((provider) => provider.dispose()); changeListener.dispose(); editor.dispose(); model.dispose();
  }, { once: true });
}

function mountAll() { document.querySelectorAll('[data-cpp-compiler]').forEach(mount); }
mountAll();
document.addEventListener('astro:page-load', mountAll);
