import { parse, NodeTypes, type ElementNode, type TemplateChildNode } from "@vue/compiler-dom";

const SITE_ORIGIN = "https://repoos.org";

/** Collapse HTML-ish inter-tag whitespace the Vue templates leave in SSR output. */
export function collapseInlineText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export function resolveMarkdownHref(href: string, origin = SITE_ORIGIN): string {
  if (!href) return href;
  if (/^https?:\/\//i.test(href) || href.startsWith("mailto:")) return href;
  if (href.startsWith("#")) return `${origin}/${href}`;
  if (href.startsWith("/")) return `${origin}${href}`;
  return `${origin}/${href}`;
}

function hasClass(node: ElementNode, token: string): boolean {
  for (const prop of node.props) {
    if (prop.type !== NodeTypes.ATTRIBUTE || prop.name !== "class") continue;
    const value = prop.value?.content ?? "";
    if (value.split(/\s+/).includes(token)) return true;
  }
  return false;
}

function attr(node: ElementNode, name: string): string {
  const prop = node.props.find((p) => p.type === NodeTypes.ATTRIBUTE && p.name === name);
  return prop && prop.type === NodeTypes.ATTRIBUTE ? (prop.value?.content ?? "") : "";
}

function findFirstTag(node: ElementNode, tagName: string): ElementNode | undefined {
  if (node.tag.toLowerCase() === tagName) return node;
  for (const child of node.children) {
    if (child.type !== NodeTypes.ELEMENT) continue;
    const found = findFirstTag(child, tagName);
    if (found) return found;
  }
  return undefined;
}

function plainText(node: ElementNode): string {
  const parts: string[] = [];
  for (const child of node.children) {
    if (child.type === NodeTypes.TEXT) {
      const text = collapseInlineText(child.content);
      if (text) parts.push(text);
    } else if (child.type === NodeTypes.ELEMENT) {
      const text = plainText(child);
      if (text) parts.push(text);
    }
  }
  return collapseInlineText(parts.join(" "));
}

const BLOCK_TAGS = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "div",
  "dl",
  "figure",
  "footer",
  "form",
  "header",
  "li",
  "main",
  "nav",
  "ol",
  "section",
  "table",
  "ul",
]);

const INLINE_CONTAINER_TAGS = new Set(["p", "span", "strong", "em", "label", "dt", "dd"]);

interface VisitContext {
  inPre: boolean;
  list: "ol" | "ul" | null;
  listIndex: number;
}

function joinBlockParts(parts: string[]): string {
  return parts
    .map((part) => part.trim())
    .filter(Boolean)
    .join("\n\n");
}

/** Turn prerendered landing HTML into agent-facing Markdown. */
export function htmlToMarkdown(html: string, origin = SITE_ORIGIN): string {
  const root = parse(html);

  function visitChildren(nodes: TemplateChildNode[], context: VisitContext): string {
    return nodes.map((child) => visit(child, context)).join("");
  }

  function visitChildrenBlocks(nodes: TemplateChildNode[], context: VisitContext): string {
    return joinBlockParts(nodes.map((child) => visit(child, context)));
  }

  function visitStatGroup(node: ElementNode, context: VisitContext): string {
    const dt = findFirstTag(node, "dt");
    const dds = node.children.filter(
      (child): child is ElementNode =>
        child.type === NodeTypes.ELEMENT && child.tag.toLowerCase() === "dd",
    );
    const label = dt ? plainText(dt) : "";
    const values = dds.map((dd) => plainText(dd)).filter(Boolean);
    if (!label || !values.length) return visitChildrenBlocks(node.children, context);
    return `${label}: ${values.join(" — ")}`;
  }

  function visit(node: TemplateChildNode, context: VisitContext): string {
    if (node.type === NodeTypes.TEXT) {
      if (context.inPre) return node.content;
      return node.content.trim() ? collapseInlineText(node.content) : "";
    }
    if (node.type !== NodeTypes.ELEMENT) return "";

    const tag = node.tag.toLowerCase();
    if (["svg", "script", "style", "button", "input", "img"].includes(tag)) return "";

    if (hasClass(node, "install-box")) {
      const code = findFirstTag(node, "code");
      const cmd = code ? plainText(code) : plainText(node).replace(/^\$\s*/, "");
      return cmd ? `\n\n\`\`\`bash\n$ ${cmd}\n\`\`\`\n\n` : "";
    }

    if (tag === "pre") {
      const body = visitChildren(node.children, { ...context, inPre: true }).trimEnd();
      return body ? `\n\n\`\`\`\n${body}\n\`\`\`\n\n` : "";
    }

    if (tag === "code" && !context.inPre) {
      const inner = collapseInlineText(visitChildren(node.children, context));
      return inner ? `\`${inner}\`` : "";
    }

    if (tag === "br") return " ";

    if (tag === "nav") {
      const links = node.children
        .filter((child): child is ElementNode => child.type === NodeTypes.ELEMENT)
        .map((child) => visit(child, context).trim())
        .filter(Boolean);
      return links.length ? `\n\n${links.join(" ")}\n\n` : "";
    }

    if (tag === "ol") {
      const items = node.children.filter(
        (child): child is ElementNode =>
          child.type === NodeTypes.ELEMENT && child.tag.toLowerCase() === "li",
      );
      const lines = items.map((li, index) => {
        const body = visitChildrenBlocks(li.children, {
          ...context,
          list: "ol",
          listIndex: index + 1,
        });
        return body ? `${index + 1}. ${body.replace(/\n\n/g, "\n   ")}` : "";
      });
      return lines.length ? `\n\n${lines.join("\n\n")}\n\n` : "";
    }

    if (tag === "ul") {
      const items = node.children.filter(
        (child): child is ElementNode =>
          child.type === NodeTypes.ELEMENT && child.tag.toLowerCase() === "li",
      );
      const lines = items.map((li) => {
        const body = visitChildrenBlocks(li.children, { ...context, list: "ul", listIndex: 0 });
        return body ? `- ${body.replace(/\n\n/g, "\n  ")}` : "";
      });
      return lines.length ? `\n\n${lines.join("\n\n")}\n\n` : "";
    }

    if (tag === "li" && !context.list) {
      const body = visitChildrenBlocks(node.children, context);
      return body ? `\n- ${body.replace(/\n\n/g, "\n  ")}\n` : "";
    }

    if (tag === "div" && findFirstTag(node, "dt")) return visitStatGroup(node, context);

    if (/^h[1-6]$/.test(tag)) {
      const heading = collapseInlineText(visitChildren(node.children, context));
      return heading ? `\n\n${"#".repeat(Number(tag[1]))} ${heading}\n\n` : "";
    }

    if (tag === "a") {
      const url = resolveMarkdownHref(attr(node, "href"), origin);
      const label = collapseInlineText(visitChildren(node.children, context));
      return label && url ? `[${label}](${url})` : label;
    }

    if (tag === "p") {
      const block = collapseInlineText(visitChildren(node.children, context));
      return block ? `\n\n${block}\n\n` : "";
    }

    if (BLOCK_TAGS.has(tag)) {
      return visitChildrenBlocks(node.children, context);
    }

    if (INLINE_CONTAINER_TAGS.has(tag)) {
      return visitChildren(node.children, context);
    }

    return visitChildren(node.children, context);
  }

  const markdown = joinBlockParts(
    root.children.map((child) => visit(child, { inPre: false, list: null, listIndex: 0 })),
  )
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/\]\(([^)]+)\)\[/g, "]($1) [")
    .replace(/\.([A-Z])/g, ".\n\n$1")
    .trim();

  return `${markdown}\n`;
}
