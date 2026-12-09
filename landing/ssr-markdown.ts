import { parse, NodeTypes, type ElementNode, type TemplateChildNode } from "@vue/compiler-dom";

/** Collapse HTML-ish inter-tag whitespace the Vue templates leave in SSR output. */
export function collapseInlineText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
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

interface VisitContext {
  inPre: boolean;
}

/** Turn prerendered landing HTML into agent-facing Markdown. */
export function htmlToMarkdown(html: string): string {
  const root = parse(html);

  function visitChildren(nodes: TemplateChildNode[], context: VisitContext): string {
    return nodes.map((child) => visit(child, context)).join("");
  }

  function visit(node: TemplateChildNode, context: VisitContext): string {
    if (node.type === NodeTypes.TEXT) {
      if (context.inPre) return node.content;
      return node.content.trim() ? collapseInlineText(node.content) : "";
    }
    if (node.type !== NodeTypes.ELEMENT) return "";

    const tag = node.tag.toLowerCase();
    if (["svg", "script", "style", "button", "input"].includes(tag)) return "";

    if (hasClass(node, "install-box")) {
      const code = findFirstTag(node, "code");
      const cmd = code ? plainText(code) : plainText(node).replace(/^\$\s*/, "");
      return cmd ? `\n\n\`\`\`bash\n$ ${cmd}\n\`\`\`\n\n` : "";
    }

    if (tag === "pre") {
      const body = visitChildren(node.children, { inPre: true }).trimEnd();
      return body ? `\n\n\`\`\`\n${body}\n\`\`\`\n\n` : "";
    }

    if (tag === "code" && !context.inPre) {
      const inner = collapseInlineText(visitChildren(node.children, context));
      return inner ? `\`${inner}\`` : "";
    }

    if (tag === "br") return " ";

    const content = visitChildren(node.children, context);

    if (tag === "nav") {
      const links = node.children
        .filter((child): child is ElementNode => child.type === NodeTypes.ELEMENT)
        .map((child) => visit(child, context).trim())
        .filter(Boolean);
      return links.length ? `\n\n${links.join(" ")}\n\n` : "";
    }

    if (/^h[1-6]$/.test(tag)) {
      const heading = collapseInlineText(content);
      return heading ? `\n\n${"#".repeat(Number(tag[1]))} ${heading}\n\n` : "";
    }

    if (tag === "a") {
      const url = attr(node, "href");
      const label = collapseInlineText(content);
      return label && url ? `[${label}](${url})` : label;
    }

    if (tag === "li") {
      const item = collapseInlineText(content);
      return item ? `\n- ${item}\n` : "";
    }

    if (tag === "p") {
      const block = collapseInlineText(content);
      return block ? `\n\n${block}\n\n` : "";
    }

    if (["section", "article", "header", "footer", "div"].includes(tag)) {
      return content;
    }

    return content;
  }

  return (
    root.children
      .map((child) => visit(child, { inPre: false }))
      .join("")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim() + "\n"
  );
}