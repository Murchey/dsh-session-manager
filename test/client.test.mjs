/**
 * Loads the browser half outside the app, checks its registrations, walks the
 * rendered page with a tiny React stand-in that supports re-renders and
 * effects, and covers the session tree: subagents nest under their parent,
 * selecting a parent selects its subagents, and archived chats are selectable
 * in one action.
 *
 * Run with: node test/client.test.mjs
 */
import assert from 'node:assert/strict';

let definition;
globalThis.window = {
  __ModuleLoader__: {
    load(value) {
      definition = value;
    },
  },
};

await import('../client.js');

assert.equal(definition.id, '@murchey/dsh-session-manager');

// ---------------------------------------------------------------------------
// Minimal React runtime: stable hook slots across renders, effect bookkeeping,
// and a render loop that lets fetch-driven updates settle.
// ---------------------------------------------------------------------------
const store = { states: [], refs: [], cursor: 0, effects: [] };
let pending = false;
const ranEffects = new Set();
const cleanups = [];

const React = {
  createElement(type, props, ...children) {
    return {
      type,
      props: props ?? {},
      children: children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false),
    };
  },
  useState(initial) {
    const index = store.cursor++;
    if (!(index in store.states)) store.states[index] = typeof initial === 'function' ? initial() : initial;
    return [
      store.states[index],
      (next) => {
        store.states[index] = typeof next === 'function' ? next(store.states[index]) : next;
        pending = true;
      },
    ];
  },
  useMemo(factory) {
    store.cursor++;
    return factory();
  },
  useCallback(fn) {
    store.cursor++;
    return fn;
  },
  useRef(initial) {
    const index = store.cursor++;
    if (!(index in store.refs)) store.refs[index] = { current: initial };
    return store.refs[index];
  },
  useEffect(fn) {
    const index = store.cursor++;
    store.effects.push({ index, fn });
  },
  useSyncExternalStore(_subscribe, getSnapshot) {
    store.cursor++;
    return getSnapshot();
  },
};

const exported = definition.factory((id) => {
  if (id === 'react') return React;
  throw new Error(`unexpected require: ${id}`);
});

assert.deepEqual(exported.inject, ['slots', 'locale', 'sessions', 'contextMenus', 'uiWorkspace']);

const registered = [];
const dictionaries = [];
const menuContributions = [];
const notifications = [];
const archiveCalls = [];
const operationLog = [];
let archiveFailure = null;
let refreshCalls = 0;
const removedSessionIds = [];
const catalogSnapshot = { ids: ['session-keep', 'session-stale'], byId: {} };
const ctx = {
  effect(callback) {
    return callback();
  },
  sessions: {
    async refresh() {
      refreshCalls++;
    },
    list: {
      getSnapshot() {
        return catalogSnapshot;
      },
    },
    handleSessionRemoved(id) {
      removedSessionIds.push(id);
    },
  },
  contextMenus: {
    register(contribution) {
      menuContributions.push(contribution);
      return () => {};
    },
    notify(text, success) {
      notifications.push({ text, success });
    },
  },
  uiWorkspace: {
    async archiveSession(sessionId, options) {
      archiveCalls.push({ sessionId, options });
      operationLog.push(`archive:${sessionId}`);
      if (archiveFailure !== null) throw archiveFailure;
    },
  },
  locale: {
    register(namespace, dicts) {
      dictionaries.push({ namespace, dicts });
      return () => {};
    },
    bind(namespace) {
      return (key, params) => (params === undefined ? key : `${key}:${JSON.stringify(params)}`);
    },
  },
  slots: {
    inject(slot, callback) {
      return callback();
    },
    register(options, Component) {
      registered.push({ slot: options.name, options, Component });
      return () => {};
    },
  },
};

exported.apply(ctx);

assert.equal(dictionaries.length, 1);
assert.equal(dictionaries[0].namespace, 'sessionShredder');
assert.equal(dictionaries[0].dicts.zh.panel, '会话存储');
assert.equal(dictionaries[0].dicts.en.panel, 'Session storage');
assert.equal(dictionaries[0].dicts.zh.archived, '已归档');
assert.equal(dictionaries[0].dicts.en.archived, 'Archived');
assert.equal(dictionaries[0].dicts.zh.selectArchived, '全选已归档');
assert.equal(dictionaries[0].dicts.en.selectArchived, 'Select archived');
assert.ok(dictionaries[0].dicts.zh.subagentCount.includes('{count}'));
assert.ok(dictionaries[0].dicts.en.archivedCount.includes('{count}'));
assert.ok(dictionaries[0].dicts.zh.deleteTitle);
assert.ok(dictionaries[0].dicts.en.deleteTitle);
assert.equal(dictionaries[0].dicts.zh.menuDelete, '删除会话');
assert.equal(dictionaries[0].dicts.en.menuDelete, 'Delete session');

assert.equal(menuContributions.length, 1, 'session context menu contribution registered');
assert.equal(menuContributions[0].target, 'session');
assert.equal(menuContributions[0].order, 700, 'delete action follows the built-in Archive item');
const overlay = registered.find((entry) => entry.slot === 'shell.overlay');
assert.ok(overlay, 'shell overlay dialog registered');
assert.equal(typeof overlay.Component, 'function');

const main = registered.find((entry) => entry.slot === 'main');
const panel = registered.find((entry) => entry.slot === 'sidebar.panellist');
assert.ok(main, 'main panel registration');
assert.equal(main.options.key, 'session-shredder');
assert.equal(typeof main.Component, 'function');
assert.equal(typeof main.options.inject, 'function');
const mainInject = main.options.inject();
assert.equal(typeof mainInject.refreshSessions, 'function');
await mainInject.refreshSessions();
assert.equal(refreshCalls, 1);
assert.equal(typeof mainInject.pruneStaleSessions, 'function');
assert.equal(typeof mainInject.getCatalogTitle, 'function');
const pruned = await mainInject.pruneStaleSessions(['session-keep']);
assert.equal(pruned, 1);
assert.deepEqual(removedSessionIds, ['session-stale']);
assert.ok(panel, 'sidebar panellist registration');
assert.equal(panel.options.id, 'session-shredder');
assert.equal(panel.options.label(), 'panel');
assert.equal(typeof panel.Component, 'function');

// ---------------------------------------------------------------------------
// Page render: one parent chat with two subagents and one unrelated chat; the
// parent is archived, so the archived shortcut can select its whole family.
// ---------------------------------------------------------------------------
const subagentA = '7f0c1a2b-1111-4111-8111-111111111111';
const subagentB = '9d2e3f4a-2222-4222-8222-222222222222';
const sessionsFixture = [
  {
    id: 'session-parent-1', title: '主会话', cwd: 'D:\\Proj', createdAt: 100, bytes: 5000,
    eventCount: 10, live: false, resident: false, archived: true, orphan: false,
    subagent: false, parentSession: null,
  },
  {
    id: subagentA, title: '子代理 A', cwd: 'D:\\Proj', createdAt: 110, bytes: 1200,
    eventCount: 4, live: false, resident: false, archived: false, orphan: false,
    subagent: true, parentSession: 'session-parent-1',
  },
  {
    id: subagentB, title: '子代理 B', cwd: 'D:\\Proj', createdAt: 120, bytes: 800,
    eventCount: 3, live: false, resident: false, archived: false, orphan: false,
    subagent: true, parentSession: 'session-parent-1',
  },
  {
    id: 'session-other-2', title: '另一个会话', cwd: 'D:\\Docs', createdAt: 90, bytes: 300,
    eventCount: 2, live: false, resident: false, archived: false, orphan: false,
    subagent: false, parentSession: null,
  },
];

for (const session of sessionsFixture) {
  catalogSnapshot.byId[session.id] = { title: session.title };
  delete session.title;
}
catalogSnapshot.ids = sessionsFixture.map((session) => session.id);
removedSessionIds.length = 0;

const fetchCalls = [];
const deletedSessionIds = new Set();
globalThis.fetch = async (url, init) => {
  fetchCalls.push({ url, init });
  operationLog.push(`fetch:${String(init?.method ?? 'GET')}:${String(url)}`);
  const isList = typeof url === 'string' && url.startsWith('/api/session-shredder/sessions');
  let body;
  if (isList) {
    const sessions = sessionsFixture.filter((session) => !deletedSessionIds.has(session.id));
    body = {
      sessions,
      total: sessions.length,
      totalBytes: sessions.reduce((sum, session) => sum + session.bytes, 0),
      hidden: 0,
      root: 'D:\\sessions',
    };
  } else if (init?.method === 'POST') {
    const payload = JSON.parse(init.body);
    for (const id of payload.sessionIds) deletedSessionIds.add(id);
    body = {
      ok: true,
      deletedBytes: sessionsFixture
        .filter((session) => payload.sessionIds.includes(session.id))
        .reduce((sum, session) => sum + session.bytes, 0),
      warnings: ['attachment objects were retained because the survivor scan was incomplete'],
      targets: payload.sessionIds.map((id) => ({ id, errors: [] })),
    };
  } else {
    body = { ok: true, deletedBytes: 0, warnings: [], targets: [] };
  }
  return { ok: true, status: 200, statusText: 'OK', json: async () => body };
};

const t = (key, params) => (params === undefined ? key : `${key}:${JSON.stringify(params)}`);
const snapshots = [];

async function renderUntilSettled() {
  let tree;
  for (let pass = 0; pass < 25; pass++) {
    pending = false;
    store.cursor = 0;
    store.effects = [];
    tree = main.Component({ t, ...mainInject });
    snapshots.push(tree);
    for (const effect of store.effects) {
      if (ranEffects.has(effect.index)) continue;
      ranEffects.add(effect.index);
      const cleanup = effect.fn();
      if (typeof cleanup === 'function') cleanups.push(cleanup);
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (!pending && pass > 0) break;
  }
  return tree;
}

function walk(node, out = { texts: [], classes: new Set(), elements: [] }) {
  if (node === null || node === undefined || node === false) return out;
  if (Array.isArray(node)) {
    for (const child of node) walk(child, out);
    return out;
  }
  if (typeof node === 'string' || typeof node === 'number') {
    out.texts.push(String(node));
    return out;
  }
  if (typeof node !== 'object') return out;
  if (typeof node.type === 'function') {
    if (node.type.name === 'SearchIcon' || node.type.name === 'ShredderIcon') walk(node.type(node.props), out);
    return out;
  }
  if (node.props?.className) out.classes.add(String(node.props.className));
  out.elements.push(node);
  for (const child of node.children) walk(child, out);
  return out;
}

const rowsOf = (tree) =>
  walk(tree).elements.filter((element) => element.type === 'li' && String(element.props.className).includes('ss-row'));
const checkboxOf = (row) => row.children.find((child) => child.type === 'input');
const textOf = (node) => walk(node).texts.join('');

await renderUntilSettled();

const loadingView = walk(snapshots[0]);
assert.ok(loadingView.classes.has('ss-spinner'), 'first paint shows the loading spinner');
assert.ok(loadingView.texts.includes('title'), 'page title comes from locale keys');

let tree = snapshots[snapshots.length - 1];
let view = walk(tree);
assert.ok(view.classes.has('ss-page'), 'page root class');
assert.ok(view.classes.has('ss-search'), 'search field');
assert.ok(view.classes.has('ss-select-all'), 'select-all control');
assert.ok(view.classes.has('ss-btn'), 'buttons');
assert.ok(view.classes.has('ss-row'), 'session rows render');
assert.ok(![...view.classes].some((name) => name.includes('ss-row-child')), 'subagent rows start collapsed');
assert.ok(view.texts.includes('archivedCount:{"count":1}'), 'archived counter is shown');
assert.ok(fetchCalls.some((call) => String(call.url).includes('/api/session-shredder/sessions?titles=0')), 'page load skips Host title folding');

const selectAllOf = (value) =>
  walk(value).elements.find((element) => element.type === 'input' && element.props['aria-label'] === 'selectAll');
const expandOf = (value) => {
  const row = rowsOf(value).find((candidate) =>
    candidate.children.some((child) => child.type === 'button' && String(child.props.className).includes('ss-expand')),
  );
  return row?.children.find((child) => child.type === 'button' && String(child.props.className).includes('ss-expand'));
};

// --- collapsed by default; expanding reveals the subagent tree ------------
let rows = rowsOf(tree);
assert.equal(rows.length, 2, 'only top-level rows show before expanding');
assert.ok(textOf(rows[0]).includes('主会话'), 'catalog title fills the parent row');
assert.ok(textOf(rows[1]).includes('另一个会话'), 'unrelated chat stays a root row');
let expandButton = expandOf(tree);
assert.ok(expandButton, 'a parent row exposes an expand toggle');
assert.equal(expandButton.props['aria-expanded'], false);
assert.equal(expandButton.props['aria-label'], 'expandChildren:{"count":2}');

// Select-all includes collapsed descendants, not just the visible rows.
selectAllOf(tree).props.onChange();
await renderUntilSettled();
tree = snapshots[snapshots.length - 1];
view = walk(tree);
assert.ok(view.texts.includes('selected:{"count":4,"size":"7.1 KiB"}'), 'select-all includes collapsed subagents');
expandButton = expandOf(tree);
expandButton.props.onClick();
await renderUntilSettled();
tree = snapshots[snapshots.length - 1];
rows = rowsOf(tree);
assert.equal(rows.length, 4, 'expanding shows every subagent row');
assert.equal(expandOf(tree).props['aria-expanded'], true);
assert.equal(checkboxOf(rows[1]).props.checked, true, 'hidden subagent was selected with select-all');
assert.equal(checkboxOf(rows[2]).props.checked, true);
selectAllOf(tree).props.onChange();
await renderUntilSettled();
tree = snapshots[snapshots.length - 1];
rows = rowsOf(tree);
assert.equal(checkboxOf(rows[0]).props.checked, false);
assert.equal(checkboxOf(rows[1]).props.checked, false);

// Collapse, then type a subagent title: search auto-expands the path and
// clearing the query restores the manual collapsed state.
expandOf(tree).props.onClick();
await renderUntilSettled();
tree = snapshots[snapshots.length - 1];
assert.equal(rowsOf(tree).length, 2, 'the toggle collapses the subtree again');
view = walk(tree);
let searchInput = view.elements.find((element) => element.type === 'input' && element.props.type === 'search');
searchInput.props.onChange({ target: { value: '子代理 A' } });
await renderUntilSettled();
tree = snapshots[snapshots.length - 1];
rows = rowsOf(tree);
assert.equal(rows.length, 2, 'search reveals the matched child and its ancestor');
assert.ok(textOf(rows[1]).includes('子代理 A'));
assert.equal(expandOf(tree), undefined, 'search results render auto-expanded without a misleading toggle');
view = walk(tree);
searchInput = view.elements.find((element) => element.type === 'input' && element.props.type === 'search');
searchInput.props.onChange({ target: { value: '' } });
await renderUntilSettled();
tree = snapshots[snapshots.length - 1];
rows = rowsOf(tree);
assert.equal(rows.length, 2, 'clearing search restores the collapsed state');
assert.ok(textOf(rows[0]).includes('主会话'));
expandOf(tree).props.onClick();
await renderUntilSettled();
tree = snapshots[snapshots.length - 1];
rows = rowsOf(tree);
assert.equal(rows.length, 4);

// --- tree order -----------------------------------------------------------
assert.ok(textOf(rows[0]).includes('主会话'), 'parent first');
assert.ok(textOf(rows[1]).includes('子代理 A'), 'first subagent directly below its parent');
assert.ok(textOf(rows[2]).includes('子代理 B'), 'second subagent below the first');
assert.ok(textOf(rows[3]).includes('另一个会话'), 'unrelated chat stays a root row');
assert.ok(String(rows[0].props.className).includes('ss-row') && !String(rows[0].props.className).includes('ss-row-child'));
assert.ok(String(rows[1].props.className).includes('ss-row-child'), 'subagent row is indented');
assert.equal(rows[1].props.style.paddingLeft, '34px', 'depth 1 indent');
assert.equal(checkboxOf(rows[1]).props.checked, false);

// --- selecting the parent selects every subagent --------------------------
checkboxOf(rows[0]).props.onChange();
await renderUntilSettled();
tree = snapshots[snapshots.length - 1];
rows = rowsOf(tree);
assert.equal(checkboxOf(rows[0]).props.checked, true, 'parent checked');
assert.equal(checkboxOf(rows[1]).props.checked, true, 'subagent A auto-selected with the parent');
assert.equal(checkboxOf(rows[2]).props.checked, true, 'subagent B auto-selected with the parent');
assert.equal(checkboxOf(rows[3]).props.checked, false, 'unrelated chat untouched');

// --- deselecting the parent clears the whole family -----------------------
checkboxOf(rows[0]).props.onChange();
await renderUntilSettled();
tree = snapshots[snapshots.length - 1];
rows = rowsOf(tree);
assert.equal(checkboxOf(rows[0]).props.checked, false);
assert.equal(checkboxOf(rows[1]).props.checked, false);
assert.equal(checkboxOf(rows[2]).props.checked, false);

// --- selecting one child makes the parent indeterminate -------------------
checkboxOf(rows[1]).props.onChange();
await renderUntilSettled();
tree = snapshots[snapshots.length - 1];
rows = rowsOf(tree);
assert.equal(checkboxOf(rows[0]).props.checked, false, 'parent alone is not selected');
assert.equal(checkboxOf(rows[1]).props.checked, true, 'the clicked subagent is selected');
const partialNode = { indeterminate: false };
checkboxOf(rows[0]).props.ref(partialNode);
assert.equal(partialNode.indeterminate, true, 'a parent with a selected child renders indeterminate');

// --- one-click archived selection -----------------------------------------
const archivedButton = walk(tree).elements.find(
  (element) => element.type === 'button' && element.children.includes('selectArchived'),
);
assert.ok(archivedButton, 'archived shortcut button exists');
assert.equal(archivedButton.props.disabled, false, 'archived shortcut is enabled');
archivedButton.props.onClick();
await renderUntilSettled();
tree = snapshots[snapshots.length - 1];
rows = rowsOf(tree);
assert.equal(checkboxOf(rows[0]).props.checked, true, 'archived parent selected');
assert.equal(checkboxOf(rows[1]).props.checked, true, 'its subagent selected too');
assert.equal(checkboxOf(rows[2]).props.checked, true);
assert.equal(checkboxOf(rows[3]).props.checked, false, 'non-archived chat left alone');

// --- per-row delete selects the whole family ------------------------------
rows = rowsOf(tree);
const deleteButton = rows[3].children
  .find((child) => child.type === 'div' && String(child.props.className).includes('ss-row-main'))
  .children.find((child) => child.type === 'div' && String(child.props.className).includes('ss-row-top'))
  .children.find((child) => child.type === 'button');
deleteButton.props.onClick();
await renderUntilSettled();
tree = snapshots[snapshots.length - 1];
const dialog = walk(tree).elements.find(
  (element) => element.type === 'div' && String(element.props.className).includes('ss-dialog'),
);
assert.ok(dialog, 'confirmation dialog opens');
const dialogItems = walk(dialog).elements.filter(
  (element) => element.type === 'li' && !String(element.props.className ?? '').includes('ss-row'),
);
assert.equal(dialogItems.length, 1, 'row delete selects that single chat');

// Deleting a parent row takes its whole subagent family with it.
rows = rowsOf(tree);
const parentDeleteButton = rows[0].children
  .find((child) => child.type === 'div' && String(child.props.className).includes('ss-row-main'))
  .children.find((child) => child.type === 'div' && String(child.props.className).includes('ss-row-top'))
  .children.find((child) => child.type === 'button');
parentDeleteButton.props.onClick();
await renderUntilSettled();
tree = snapshots[snapshots.length - 1];
const familyDialog = walk(tree).elements.find(
  (element) => element.type === 'div' && String(element.props.className).includes('ss-dialog'),
);
assert.ok(familyDialog, 'family confirmation dialog opens');
const familyItems = walk(familyDialog).elements.filter(
  (element) => element.type === 'li' && !String(element.props.className ?? '').includes('ss-row'),
);
assert.equal(familyItems.length, 3, 'parent delete selects the parent and both subagents');

// --- page CSS contract ----------------------------------------------------
view = walk(snapshots[snapshots.length - 1]);
const style = view.elements.find((element) => element.type === 'style');
assert.ok(style, 'page-local style element');
const css = style.children.join('');
assert.ok(css.includes('--dsw-alias-bg-base'), 'theme tokens are used');
assert.ok(css.includes('--dsw-alias-label-secondary'), 'secondary label token is used');
assert.ok(css.includes('backdrop-filter:brightness(.55)'), 'dialog scrim dims instead of washing the screen white');
assert.ok(css.includes('.ss-badge-archived'), 'archived sessions have a visible badge');
assert.ok(css.includes('.ss-row-child'), 'nested rows have their own style');
assert.ok(!css.includes('bg-overlay) 78%'), 'the old milky overlay is gone');
assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(css), 'no literal hex colors in page CSS');
assert.ok(!css.includes('@deepseek-ai/dsh-client-ui-primitives'), 'no UI-primitive dependency');

const icon = panel.Component({ size: 18, active: false });
assert.equal(icon.type, 'svg');
assert.equal(icon.props.width, 18);
assert.equal(icon.props['aria-hidden'], 'true');

assert.ok(!Object.keys(dictionaries[0].dicts.zh).some((key) => key.length === 0), 'dictionary keys are non-empty');


// --- context menu: delete a family directly from the session row menu -----
for (const cleanup of cleanups.splice(0)) {
  try { cleanup(); } catch {}
}
store.states = [];
store.refs = [];
store.effects = [];
store.cursor = 0;
ranEffects.clear();
pending = false;

const menuActions = await menuContributions[0].resolve(
  { sessionId: 'session-parent-1', displayTitle: '主会话' },
  new AbortController().signal,
);
assert.equal(menuActions.length, 1, 'one session menu action');
assert.equal(menuActions[0].label, 'menuDelete');
assert.equal(menuActions[0].danger, true, 'delete action is marked dangerous');
assert.equal(menuActions[0].separatorBefore, true);
assert.equal(menuActions[0].afterContent, true, 'delete action belongs to the footer group after Archive');

const overlayInject = overlay.options.inject();
assert.equal(typeof overlayInject.flow.open, 'function');
assert.equal(typeof overlayInject.notifyMessage, 'function');
const callsBeforeMenu = fetchCalls.length;
menuActions[0].run();
await new Promise((resolve) => setTimeout(resolve, 0));
assert.equal(overlayInject.flow.getSnapshot().phase, 'ready', 'menu action prepares the family');
assert.ok(
  fetchCalls.length > callsBeforeMenu &&
    String(fetchCalls[callsBeforeMenu].url).includes('/api/session-shredder/sessions?titles=0'),
  'menu action opens no per-session title scan',
);

async function renderOverlayUntilSettled() {
  let node;
  for (let pass = 0; pass < 25; pass++) {
    pending = false;
    store.cursor = 0;
    store.effects = [];
    node = overlay.Component({ t, ...overlayInject });
    for (const effect of store.effects) {
      if (ranEffects.has(effect.index)) continue;
      ranEffects.add(effect.index);
      const cleanup = effect.fn();
      if (typeof cleanup === 'function') cleanups.push(cleanup);
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (!pending && pass > 0) break;
  }
  return node;
}

let overlayTree = await renderOverlayUntilSettled();
let overlayView = walk(overlayTree);
assert.ok(overlayView.texts.includes('deleteTitle'), 'menu confirmation dialog is visible');
assert.ok(overlayView.texts.includes('deleteBody:{"count":3,"size":"6.8 KiB"}'), 'dialog announces the whole family');
assert.ok(overlayView.texts.includes('includesSubagents:{"count":2}'), 'dialog names the subagent count');
assert.ok(overlayView.texts.includes('主会话') && overlayView.texts.includes('子代理 A') && overlayView.texts.includes('子代理 B'), 'dialog lists the family using catalog titles');

const confirmButton = overlayView.elements.find(
  (element) => element.type === 'button' && element.children.includes('confirmDelete'),
);
assert.ok(confirmButton, 'menu dialog has a confirm button');
const deleteCallsBefore = fetchCalls.length;
const operationsBeforeConfirm = operationLog.length;
confirmButton.props.onClick();
assert.equal(overlayInject.flow.getSnapshot().busy, true, 'flow enters busy state while deleting');
assert.equal(archiveCalls.length, 1, 'direct menu delete archives the clicked session first');
assert.equal(archiveCalls[0].sessionId, 'session-parent-1', 'only the clicked session is archived before its family is deleted');
assert.equal(archiveCalls[0].options.stopActivity, true, 'residual activity may be stopped during archive');
assert.equal(fetchCalls.length, deleteCallsBefore, 'the delete request waits for archive to finish');
await new Promise((resolve) => setTimeout(resolve, 0));

const postCall = fetchCalls.slice(deleteCallsBefore).find((call) => call.init?.method === 'POST');
assert.ok(postCall, 'confirm posts to the delete route after archiving');
const deleteFlowOps = operationLog
  .slice(operationsBeforeConfirm)
  .filter((entry) => entry.startsWith('archive:') || entry.startsWith('fetch:POST:'));
assert.deepEqual(deleteFlowOps, [
  'archive:session-parent-1',
  'fetch:POST:/api/session-shredder/delete',
], 'archive completes before the irreversible delete request');
const postBody = JSON.parse(postCall.init.body);
assert.equal(postBody.confirm, true);
assert.equal(postBody.purgeAttachments, true);
assert.deepEqual(postBody.sessionIds, ['session-parent-1', subagentA, subagentB], 'whole family is deleted, including collapsed subagents');
assert.equal(notifications.length, 1, 'success toast is shown');
assert.equal(notifications[0].success, true);
assert.ok(notifications[0].text.startsWith('done:{"count":3,"size":"6.8 KiB"}'), 'success summary is shown');
assert.ok(notifications[0].text.includes('attachment objects were retained'), 'success warnings are surfaced instead of discarded');
assert.deepEqual([...removedSessionIds].sort(), [subagentA, subagentB, 'session-parent-1'], 'sidebar catalog drops the deleted family');
assert.equal(overlayInject.flow.getSnapshot().open, false, 'dialog closes after success');
assert.equal(await renderOverlayUntilSettled(), null, 'closed dialog renders nothing');

// An archive refusal must stop before the destructive request.
archiveFailure = new Error('archive refused by test');
await overlayInject.flow.open({ sessionId: 'session-other-2', displayTitle: '另一个会话' });
assert.equal(overlayInject.flow.getSnapshot().phase, 'ready');
const postsBeforeArchiveFailure = fetchCalls.filter((call) => call.init?.method === 'POST').length;
const archiveFailed = await overlayInject.flow.confirm();
assert.equal(archiveFailed.ok, false);
assert.equal(archiveFailed.retry, true);
assert.match(overlayInject.flow.getSnapshot().error, /archive refused by test/);
assert.equal(overlayInject.flow.getSnapshot().busy, false);
assert.equal(overlayInject.flow.getSnapshot().open, true, 'dialog stays open after archive failure');
assert.equal(
  fetchCalls.filter((call) => call.init?.method === 'POST').length,
  postsBeforeArchiveFailure,
  'archive failure never sends the delete request',
);
assert.equal(archiveCalls.length, 2, 'the failed archive was attempted once');
archiveFailure = null;
overlayInject.flow.dismiss();
assert.equal(overlayInject.flow.getSnapshot().open, false);

for (const cleanup of cleanups) {
  try {
    cleanup();
  } catch {
    // A cleanup must never fail the suite.
  }
}

console.log('client.test.mjs: all checks passed');