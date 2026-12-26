// Just enough DOM to run the console page without a browser. There is no HTML
// parser on purpose: any attempt to set markup fails the test.
class Node {
  constructor(tag, text) { this.tagName = tag; this.data = text; this.childNodes = []; this.attributes = {}; this.listeners = {}; this.parent = null; this.value = ''; }
  append(...nodes) { for (const node of nodes) { const n = node instanceof Node ? node : new Node(undefined, String(node)); n.parent = this; this.childNodes.push(n); } }
  replaceChildren(...nodes) { this.childNodes = []; this.append(...nodes); }
  setAttribute(name, value) { this.attributes[name] = String(value); if (name === 'value') this.value = String(value); }
  removeAttribute(name) { delete this.attributes[name]; }
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
  async fire(type, extra = {}) { for (const fn of this.listeners[type] ?? []) await fn({preventDefault() {}, target: this, currentTarget: this, ...extra}); }
  focus() {}
  get textContent() { return this.tagName === undefined ? this.data : this.childNodes.map(n => n.textContent).join(''); }
  set textContent(value) { this.replaceChildren(value); }
  set innerHTML(_) { throw Error('markup must never be set'); }
  set outerHTML(_) { throw Error('markup must never be set'); }
  insertAdjacentHTML() { throw Error('markup must never be set'); }
  all(match) { return this.childNodes.flatMap(n => [...(n.tagName && match(n) ? [n] : []), ...n.all(match)]); }
}
export function fakeDocument(ids) {
  const body = new Node('body'), byId = new Map(ids.map(id => { const n = new Node('div'); n.setAttribute('id', id); body.append(n); return [id, n]; }));
  return {body, hidden: false, listeners: {}, createElement: tag => new Node(tag), createTextNode: text => new Node(undefined, String(text)),
    getElementById: id => byId.get(id) ?? null, addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); },
    button: text => body.all(n => n.tagName === 'button').find(n => n.textContent === text), tags: () => new Set(body.all(() => true).map(n => n.tagName))};
}
