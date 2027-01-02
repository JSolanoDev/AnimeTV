"use strict";

// Reads the HTML of a provider page with the small part of jQuery's manner the
// providers use. It stands directly on the maintained parser and selector
// packages: cheerio pins old majors of them with known denial-of-service holes.
const parser = require("parse5");
const { adapter } = require("parse5-htmlparser2-tree-adapter");
const { compile, is } = require("css-select");
const { filter, textContent, removeElement } = require("domutils");
const { Element, cloneNode, isTag } = require("domhandler");

const options = { treeAdapter: adapter };
// The selector package skips what is inside a <template>; providers do put rows
// there, so the walk is ours and only the matching is theirs.
const selectAll = (selector, nodes) => filter(compile(selector), nodes, true, Infinity);

class Selection {
  constructor(nodes, previous = null) {
    this.nodes = [...new Set(nodes)];
    this.previous = previous;
    this.length = this.nodes.length;
    this.nodes.forEach((node, index) => { this[index] = node; });
  }
  [Symbol.iterator]() { return this.nodes[Symbol.iterator](); }
  with(nodes) { return new Selection(nodes, this); }
  end() { return this.previous || new Selection([]); }
  toArray() { return [...this.nodes]; }
  each(visit) {
    for (let index = 0; index < this.length; index++) {
      if (visit.call(this.nodes[index], index, this.nodes[index]) === false) break;
    }
    return this;
  }
  first() { return this.with(this.nodes.slice(0, 1)); }
  find(selector) {
    return this.with(this.nodes.flatMap((node) => selectAll(selector, node.children || [])));
  }
  children(selector) {
    return this.with(this.nodes.flatMap((node) => (node.children || []).filter((child) =>
      isTag(child) && (!selector || is(child, selector)))));
  }
  parent() { return this.with(this.nodes.map((node) => node.parent).filter((node) => node && isTag(node))); }
  closest(selector) {
    return this.with(this.nodes.map((node) => {
      while (node && !(isTag(node) && is(node, selector))) node = node.parent;
      return node;
    }).filter(Boolean));
  }
  attr(name) {
    const attributes = this.nodes[0]?.attribs;
    return attributes && Object.hasOwn(attributes, name) ? attributes[name] : undefined;
  }
  text() { return this.nodes.map((node) => textContent(node)).join(""); }
  clone() { return this.with(this.nodes.map((node) => cloneNode(node, true))); }
  remove() {
    this.nodes.forEach((node) => removeElement(node));
    return this;
  }
  // Only ever sets: no provider reads markup back.
  html(markup) {
    for (const node of this.nodes) {
      node.children = [];
      for (const child of [...parser.parseFragment(node, String(markup), options).children]) adapter.appendChild(node, child);
    }
    return this;
  }
}

function load(html) {
  const root = parser.parse(String(html ?? ""), options);
  return (target) => {
    if (typeof target !== "string") return new Selection(target ? [target] : []);
    const tag = target.match(/^<([a-z][a-z0-9]*)>$/i);
    return new Selection(tag ? [new Element(tag[1].toLowerCase(), {})] : selectAll(target, root));
  };
}

module.exports = { load };
