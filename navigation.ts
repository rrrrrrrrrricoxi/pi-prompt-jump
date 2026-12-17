import * as ui from "@earendil-works/pi-tui";
import type { Component } from "@earendil-works/pi-tui";

import { containerChildren, skillBlock, userText } from "./host.ts";
export type PromptAnchor = { row: number; end: number; text: string; label: string };
export function firstLine(text: string): string {
  return text.trimStart().split(/\r?\n/, 1)[0]
    .replace(/\x1b\][\s\S]*?(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/[\x00-\x1f\x7f]/g, " ").trim() || "[empty prompt]";
}

// Use actual rendered heights, so wrapping and compact/expanded tools do not break targets.
export function collectPrompts(document: Component, width: number, labelFor: (text: string) => string | undefined = () => undefined, renderedHeight?: number): { anchors: PromptAnchor[]; height: number } {
  // Refresh rendered projections before traversing them (expand/collapse and
  // Fold on/off can change the visible tree since the previous frame).
  const height = renderedHeight ?? document.render(width).length;
  const anchors: PromptAnchor[] = [];
  let row = 0;
  function visit(component: Component, measuredHeight: number) {
    const text = userText(component);
    const skill = skillBlock(component);
    if (text !== undefined) {
      const height = measuredHeight;
      anchors.push({ row, end: row + height, text, label: firstLine(labelFor(text) || text) });
      row += height;
      return;
    }
    if (skill) {
      const height = measuredHeight;
      const text = `/skill:${skill.name}`;
      anchors.push({ row, end: row + height, text, label: firstLine(text) });
      row += height;
      return;
    }
    // Only recurse through plain Containers: Box/Stack padding and gaps have their own height.
    const children = containerChildren(component);
    if (children) {
      let skipSkillArguments = false;
      // Pi 1.10 keeps the exact visible child output for native mouse dispatch.
      // Read its lengths after rendering; rendering leaves again can recolor and
      // copy thousands of Fold reply rows, and can disturb inset tool panes.
      const layout = (component as any).childLines;
      const parts = layout?.width === width && Array.isArray(layout.parts) &&
        layout.children?.length === children.length && layout.parts.length === children.length &&
        children.every((child, index) => layout.children[index] === child && Array.isArray(layout.parts[index]))
        ? layout.parts : undefined;
      for (const [index, child] of children.entries()) {
        const childHeight = parts ? parts[index].length : child.render(width).length;
        if (skipSkillArguments && typeof ui.Spacer === "function" && child instanceof ui.Spacer) {
          row += childHeight;
          continue;
        }
        if (skipSkillArguments && userText(child) !== undefined) {
          row += childHeight;
          skipSkillArguments = false;
          continue;
        }
        skipSkillArguments = false;
        visit(child, childHeight);
        if (skillBlock(child)?.userMessage) skipSkillArguments = true;
      }
      return;
    }
    row += measuredHeight;
  }
  visit(document, height);
  return { anchors, height: row };
}
export function precedingPrompt(anchors: PromptAnchor[], top: number): PromptAnchor | undefined {
  let result: PromptAnchor | undefined;
  for (const anchor of anchors) {
    if (anchor.row > top) break;
    result = anchor;
  }
  return result;
}
export function navigationTarget(anchors: PromptAnchor[], top: number, action: string): PromptAnchor | undefined {
  if (action === "current") return precedingPrompt(anchors, top);
  if (action === "last") return anchors.at(-1);
  if (action === "next") return anchors.find(anchor => anchor.row > top);
  if (action === "prev") return [...anchors].reverse().find(anchor => anchor.row < top);
  return undefined;
}
