// A small fake DOM for running the in-page read script (lib/shared/page-read-form.mjs) on a fixture with no browser: a
// parser for simple, well-formed fixture HTML and the element and document members the read script touches. Selectors
// cover what the script and fixtures use: comma lists, descendant compounds of a tag, #id, .class and attribute tests
// ([a], [a=v], [a="v"], [a*=v], [a^=v], [a~=v]). Every element is laid out (getClientRects has one box) unless it is a hidden
// input. Fixtures only; it is no general HTML parser.
import vm from 'node:vm';

const VOID = new Set(['input', 'br', 'img', 'meta', 'link', 'hr']);
const decode = (t) => t.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

class Node {
  constructor(tag, attrs = {}) {
    this.tagName = tag.toUpperCase();
    this.attrs = attrs;
    this.childNodes = [];
    this.parentElement = null;
    this.nodeType = 1;
    this.value = tag === 'input' || tag === 'textarea' ? (attrs.value ?? '') : undefined;
  }
  get children() { return this.childNodes.filter((c) => c instanceof Node); }
  get id() { return this.attrs.id ?? ''; }
  get name() { return this.attrs.name ?? ''; }
  get type() { return this.attrs.type ?? (this.tagName === 'BUTTON' ? 'submit' : 'text'); }
  get checked() { return 'checked' in this.attrs; }
  get disabled() { return 'disabled' in this.attrs; }
  get required() { return 'required' in this.attrs; }
  get tabIndex() { return 'tabindex' in this.attrs ? Number(this.attrs.tabindex) : 0; }
  get textContent() { return this.childNodes.map((c) => (typeof c === 'string' ? c : c.textContent)).join(''); }
  get innerText() { return this.textContent; }
  getAttribute(a) { return a in this.attrs ? this.attrs[a] : null; }
  hasAttribute(a) { return a in this.attrs; }
  getRootNode() { let n = this; while (n.parentElement) n = n.parentElement; return n.doc ?? n; }
  getClientRects() { return this.tagName === 'INPUT' && this.attrs.type === 'hidden' ? [] : [{}]; }
  getBoundingClientRect() { return { width: 100, height: 20 }; }
  contains(n) { for (let x = n; x; x = x.parentElement) if (x === this) return true; return false; }
  matches(sel) { return parseList(sel).some((chain) => matchChain(this, chain)); }
  closest(sel) { for (let x = this; x; x = x.parentElement) if (x.matches(sel)) return x; return null; }
  descendants() { return this.children.flatMap((c) => [c, ...c.descendants()]); }
  querySelectorAll(sel) { const chains = parseList(sel); return this.descendants().filter((n) => chains.some((c) => matchChain(n, c))); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
}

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
      const el = new Node(m[2].toLowerCase(), attrs);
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
    getElementById: (id) => root.descendants().find((n) => n.id === id) ?? null,
  };
  root.doc = doc;
  return doc;
}

/** runRead(script, html) -> what the read script returns on the fixture page (host 127.0.0.1). */
export function runRead(script, html) {
  const document = parse(html);
  return vm.runInNewContext(script, { document, window: {}, location: { hostname: '127.0.0.1', pathname: '/fixture/form', href: 'http://127.0.0.1/fixture/form' }, getComputedStyle: () => ({}), URL });
}
