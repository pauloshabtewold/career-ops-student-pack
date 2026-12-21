// A small fake DOM for running the in-page read script (lib/shared/page-read-form.mjs) on a fixture with no browser: a
// parser for simple, well-formed fixture HTML and the element and document members the read script touches. Selectors
// cover what the script and fixtures use: comma lists, descendant compounds of a tag, #id, .class and attribute tests
// ([a], [a=v], [a="v"], [a*=v], [a^=v], [a~=v]). Every element is laid out (getClientRects has one box) unless it is a hidden
// input, is detached, or it or an ancestor carries hidden or style display:none; an element whose own style says
// display:contents has no box of its own (as in Chromium), its children keep theirs. click() and showPicker() sit on the
// prototypes a browser has them on (Node stands for HTMLElement, InputNode for HTMLInputElement); a file input that
// would open the native picker counts it in pickers instead. Listeners added with addEventListener (on an element or the
// document) run on dispatchEvent, a bubbling event reaching every ancestor and then the document; a click dispatches a
// bubbling click event after its state change and onclick, focus a focus event, and blur a blur event then a bubbling
// focusout. hidden, dataset and a textContent setter work as in a browser, and runRead's getComputedStyle gives a
// pseudo-element's content from data-fake-before or data-fake-after. Fixtures only; it is no general HTML parser.
import vm from 'node:vm';

const VOID = new Set(['input', 'br', 'img', 'meta', 'link', 'hr']);
const decode = (t) => t.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

export class Node {
  #value;
  #checked;
  constructor(tag, attrs = {}) {
    this.tagName = tag.toUpperCase();
    this.attrs = attrs;
    this.childNodes = [];
    this.parentElement = null;
    this.nodeType = 1;
    this.files = [];
    this.onclick = null;
    this.#value = tag === 'input' || tag === 'textarea' ? (attrs.value ?? '') : undefined;
    this.#checked = 'checked' in attrs;
  }
  get value() {
    if (this.tagName === 'SELECT') return this.selectedOptions[0]?.value ?? '';
    return this.tagName === 'OPTION' ? (this.attrs.value ?? this.textContent.trim()) : this.#value;
  }
  set value(v) { this.#value = v; }
  get options() { return this.tagName === 'SELECT' ? this.querySelectorAll('option') : undefined; }
  get selectedOptions() { const all = this.options ?? []; return [all.find((o) => 'selected' in o.attrs) ?? all[0]].filter(Boolean); }
  get children() { return this.childNodes.filter((c) => c instanceof Node); }
  get id() { return this.attrs.id ?? ''; }
  get name() { return this.attrs.name ?? ''; }
  get type() { return this.attrs.type ?? (this.tagName === 'BUTTON' ? 'submit' : 'text'); }
  get checked() { return this.#checked; }
  set checked(v) { this.#checked = Boolean(v); }
  get form() { return this.closest('form'); }
  get previousElementSibling() { const row = this.parentElement?.children ?? []; return row[row.indexOf(this) - 1] ?? null; }
  get isConnected() { let n = this; while (n.parentElement) n = n.parentElement; return Boolean(n.doc); }
  get rendered() { for (let x = this; x; x = x.parentElement) if ('hidden' in x.attrs || /display:\s*none/.test(x.attrs.style ?? '')) return false; return this.isConnected; }
  get disabled() { return 'disabled' in this.attrs; }
  get required() { return 'required' in this.attrs; }
  get tabIndex() { return 'tabindex' in this.attrs ? Number(this.attrs.tabindex) : 0; }
  get textContent() { return this.childNodes.map((c) => (typeof c === 'string' ? c : c.textContent)).join(''); }
  set textContent(v) { for (const c of this.children) c.parentElement = null; this.childNodes = [String(v)]; }
  get hidden() { return 'hidden' in this.attrs; }
  set hidden(v) { if (v) this.attrs.hidden = ''; else delete this.attrs.hidden; }
  get dataset() { return Object.fromEntries(Object.entries(this.attrs).filter(([k]) => k.startsWith('data-')).map(([k, v]) => [k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase()), v])); }
  get innerText() {
    if (!this.rendered) return this.textContent;
    return this.childNodes.map((c) => (typeof c === 'string' ? c : c.rendered ? c.innerText : '')).join('');
  }
  getAttribute(a) { return a in this.attrs ? this.attrs[a] : null; }
  hasAttribute(a) { return a in this.attrs; }
  setAttribute(a, v) { this.attrs[a] = String(v); }
  removeAttribute(a) { delete this.attrs[a]; }
  appendChild(n) { n.remove(); n.parentElement = this; this.childNodes.push(n); return n; }
  remove() { const row = this.parentElement?.childNodes; if (row) row.splice(row.indexOf(this), 1); this.parentElement = null; }
  click() {
    if (this.disabled) return;
    if (this.tagName === 'INPUT' && this.type === 'file') this.pickers = (this.pickers ?? 0) + 1;
    if (this.tagName === 'INPUT' && this.type === 'checkbox') this.checked = !this.checked;
    if (this.tagName === 'INPUT' && this.type === 'radio') {
      for (const r of this.getRootNode().querySelectorAll('input')) if (r.type === 'radio' && r.name === this.name) r.checked = false;
      this.checked = true;
    }
    if (this.onclick) this.onclick();
    this.dispatchEvent({ type: 'click', bubbles: true });
  }
  focus() { this.dispatchEvent({ type: 'focus', bubbles: false }); }
  blur() { this.dispatchEvent({ type: 'blur', bubbles: false }); this.dispatchEvent({ type: 'focusout', bubbles: true }); }
  addEventListener(type, fn) { (this.listeners ??= {})[type] = [...(this.listeners[type] ?? []), fn]; }
  dispatchEvent(ev) {
    if (!ev.target) Object.defineProperty(ev, 'target', { value: this, configurable: true });
    for (let n = this; n; n = ev.bubbles ? n.parentElement : null) for (const fn of n.listeners?.[ev.type] ?? []) fn.call(n, ev);
    const doc = this.getRootNode();
    if (ev.bubbles && !(doc instanceof Node)) for (const fn of doc.listeners?.[ev.type] ?? []) fn.call(doc, ev);
    return true;
  }
  scrollIntoView() {}
  getRootNode() { let n = this; while (n.parentElement) n = n.parentElement; return n.doc ?? n; }
  getClientRects() { return !this.rendered || /display\s*:\s*contents/i.test(this.attrs.style ?? '') || (this.tagName === 'INPUT' && this.attrs.type === 'hidden') ? [] : [{}]; }
  getBoundingClientRect() { return { width: 100, height: 20 }; }
  contains(n) { for (let x = n; x; x = x.parentElement) if (x === this) return true; return false; }
  matches(sel) { return parseList(sel).some((chain) => matchChain(this, chain)); }
  closest(sel) { for (let x = this; x; x = x.parentElement) if (x.matches(sel)) return x; return null; }
  descendants() { return this.children.flatMap((c) => [c, ...c.descendants()]); }
  querySelectorAll(sel) { const chains = parseList(sel); return this.descendants().filter((n) => chains.some((c) => matchChain(n, c))); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
}

export class InputNode extends Node {
  showPicker() { this.pickers = (this.pickers ?? 0) + 1; }
}
const create = (tag, attrs) => (tag === 'input' ? new InputNode(tag, attrs) : new Node(tag, attrs));

// One compound: { tag, id, classes, attrs: [{ name, op, value }] }; a chain is compounds joined by descendant spaces.
function parseCompound(text) {
  const out = { tag: null, id: null, classes: [], attrs: [] };
  const re = /^([a-zA-Z*][\w-]*)|#([\w-]+)|\.([\w-]+)|\[([\w-]+)(?:([*^~]?=)(?:"([^"]*)"|([^\]]*)))?\]/g;
  let m;
  let used = 0;
  while ((m = re.exec(text)) && m.index === used) {
    used += m[0].length;
    if (m[1]) out.tag = m[1] === '*' ? null : m[1].toUpperCase();
    else if (m[2]) out.id = m[2];
    else if (m[3]) out.classes.push(m[3]);
    else out.attrs.push({ name: m[4], op: m[5] ?? null, value: m[6] ?? m[7] ?? '' });
  }
  return used === text.length ? out : null;
}
const parseList = (sel) => sel.split(',').map((s) => s.trim().split(/\s+/).map(parseCompound));
function matchCompound(n, c) {
  if (!c) return false;
  if (c.tag && n.tagName !== c.tag) return false;
  if (c.id && n.id !== c.id) return false;
  const cls = String(n.attrs.class ?? '').split(/\s+/);
  if (c.classes.some((k) => !cls.includes(k))) return false;
  return c.attrs.every(({ name, op, value }) => {
    const v = n.getAttribute(name);
    if (v === null) return false;
    return op === null ? true : op === '=' ? v === value : op === '*=' ? v.includes(value) : op === '~=' ? v.split(/\s+/).includes(value) : v.startsWith(value);
  });
}
function matchChain(n, chain) {
  if (!matchCompound(n, chain[chain.length - 1])) return false;
  let i = chain.length - 2;
  for (let up = n.parentElement; up && i >= 0; up = up.parentElement) if (matchCompound(up, chain[i])) i -= 1;
  return i < 0;
}

/** parse(html) -> a fake document holding the fixture's elements under one html root. */
export function parse(html) {
  const root = new Node('html');
  const stack = [root];
  const re = /<!--[\s\S]*?-->|<\/([\w-]+)\s*>|<([\w-]+)((?:\s+[\w-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*\/?>|([^<]+)/g;
  for (let m; (m = re.exec(html));) {
    const top = stack[stack.length - 1];
    if (m[1]) { if (stack.length > 1) stack.pop(); continue; }
    if (m[2]) {
      const attrs = {};
      for (const a of m[3].matchAll(/([\w-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) attrs[a[1].toLowerCase()] = decode(a[2] ?? a[3] ?? a[4] ?? '');
      const el = create(m[2].toLowerCase(), attrs);
      el.parentElement = top === root ? root : top;
      top.childNodes.push(el);
      if (!VOID.has(m[2].toLowerCase()) && !m[0].endsWith('/>')) stack.push(el);
      continue;
    }
    if (m[4] && m[0].trim()) top.childNodes.push(decode(m[4]));
  }
  const doc = {
    documentElement: root,
    querySelectorAll: (sel) => [root, ...root.descendants()].filter((n) => n.matches(sel)),
    querySelector: (sel) => doc.querySelectorAll(sel)[0] ?? null,
    get body() { return root.querySelector('body'); },
    createElement: (tag) => create(tag.toLowerCase(), {}),
    getElementById: (id) => root.descendants().find((n) => n.id === id) ?? null,
    addEventListener: (type, fn) => { (doc.listeners ??= {})[type] = [...(doc.listeners[type] ?? []), fn]; },
  };
  root.doc = doc;
  return doc;
}

// getComputedStyle for the fake page: a pseudo-element's content comes from the element's data-fake-before or
// data-fake-after attribute (CSS generated content a fixture cannot express otherwise); 'none' when absent. The element
// itself reports display only when its style attribute sets it.
const styleDisplay = (el) => /display\s*:\s*([a-z-]+)/i.exec((el && el.getAttribute && el.getAttribute('style')) || '')?.[1]?.toLowerCase();
export const computedStyle = (el, pseudo) => (pseudo ? { content: (el && el.getAttribute && el.getAttribute(`data-fake-${String(pseudo).replace(/:/g, '')}`)) ?? 'none' } : styleDisplay(el) ? { display: styleDisplay(el) } : {});
/** runRead(script, page) -> what the read script returns on a fixture page (host 127.0.0.1): its HTML, or its parsed document. */
export function runRead(script, page) {
  const document = typeof page === 'string' ? parse(page) : page;
  return vm.runInNewContext(script, { document, window: {}, location: { hostname: '127.0.0.1', pathname: '/fixture/form', href: 'http://127.0.0.1/fixture/form' }, getComputedStyle: computedStyle, URL });
}
