/**
 * Just enough CSS to resolve the <style> blocks real design tools write — mostly Illustrator's
 * `.st0{fill:none;stroke:#FF0000;}` classes, which the old app silently ignored (losing colours).
 * Supports compound selectors (tag, #id, .class, *) and selector lists; anything with
 * combinators or pseudo-classes is skipped.
 */

export interface CssRule {
  selector: SimpleSelector;
  decls: Record<string, string>;
  specificity: number;
  order: number;
}

interface SimpleSelector {
  tag?: string;
  id?: string;
  classes: string[];
}

function parseSelector(sel: string): SimpleSelector | null {
  sel = sel.trim();
  if (!sel || /[\s>+~:[\]]/.test(sel)) return null;
  const m = /^(\*|[a-zA-Z][\w-]*)?((?:[.#][\w-]+)*)$/.exec(sel);
  if (!m) return null;
  const out: SimpleSelector = { classes: [] };
  if (m[1] && m[1] !== "*") out.tag = m[1].toLowerCase();
  for (const part of m[2].match(/[.#][\w-]+/g) ?? []) {
    if (part[0] === "#") out.id = part.slice(1);
    else out.classes.push(part.slice(1));
  }
  return out;
}

export function parseDeclarations(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const decl of text.split(";")) {
    const i = decl.indexOf(":");
    if (i < 0) continue;
    const prop = decl.slice(0, i).trim().toLowerCase();
    const value = decl.slice(i + 1).replace(/!important/i, "").trim();
    if (prop) out[prop] = value;
  }
  return out;
}

/** Remove @-rules (with or without blocks) so only plain style rules remain. */
function stripAtRules(css: string): string {
  let out = "";
  let i = 0;
  while (i < css.length) {
    if (css[i] === "@") {
      const semi = css.indexOf(";", i);
      const brace = css.indexOf("{", i);
      if (brace < 0 || (semi >= 0 && semi < brace)) {
        i = semi < 0 ? css.length : semi + 1;
        continue;
      }
      let depth = 0;
      let j = brace;
      for (; j < css.length; j++) {
        if (css[j] === "{") depth++;
        else if (css[j] === "}" && --depth === 0) break;
      }
      i = j + 1;
      continue;
    }
    out += css[i++];
  }
  return out;
}

export function parseStylesheet(css: string, startOrder = 0): CssRule[] {
  const clean = stripAtRules(css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/<!\[CDATA\[|\]\]>/g, ""));
  const rules: CssRule[] = [];
  let order = startOrder;
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(clean))) {
    const decls = parseDeclarations(m[2]);
    for (const s of m[1].split(",")) {
      const selector = parseSelector(s);
      if (!selector) continue;
      const specificity =
        (selector.id ? 100 : 0) + selector.classes.length * 10 + (selector.tag ? 1 : 0);
      rules.push({ selector, decls, specificity, order: order++ });
    }
  }
  return rules;
}

function matches(sel: SimpleSelector, el: Element): boolean {
  if (sel.tag && el.localName.toLowerCase() !== sel.tag) return false;
  if (sel.id && el.getAttribute("id") !== sel.id) return false;
  if (sel.classes.length) {
    const cls = (el.getAttribute("class") ?? "").split(/\s+/);
    if (!sel.classes.every((c) => cls.includes(c))) return false;
  }
  return true;
}

/** Declarations from matching rules, applied in cascade order (specificity, then source order). */
export function matchedDeclarations(rules: CssRule[], el: Element): Record<string, string> {
  const hits = rules
    .filter((r) => matches(r.selector, el))
    .sort((a, b) => a.specificity - b.specificity || a.order - b.order);
  return Object.assign({}, ...hits.map((r) => r.decls));
}
