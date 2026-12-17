import * as ui from "@earendil-works/pi-tui";
import type { Component, TUI, ScrollView } from "@earendil-works/pi-tui";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { hostUnavailableReason } from "./host.ts";
import { collectPrompts, precedingPrompt, navigationTarget, type PromptAnchor } from "./navigation.ts";

type MountedTUI = TUI & { getMountedRoots: () => readonly Component[] };
export function installStrip(tui: TUI, theme: Theme, labelFor: (text: string) => string | undefined = () => undefined,
  onUnavailable: (reason: string) => void = () => {}) {
  const unavailable = (reason: string) => { onUnavailable(reason); return undefined; };
  const reason = hostUnavailableReason(tui, theme);
  if (reason) return unavailable(reason);
  const { ScrollView, VStack, parseColor, truncateToWidth, visibleWidth } = ui;
  const mounted = () => (tui as MountedTUI).getMountedRoots();
  const ownerKey = Symbol.for("notrico/sticky-prompt-strip/owner");
  let roots = mounted();
  const previous = roots?.[0] as any;
  if (previous?.[ownerKey]?.dispose) { previous[ownerKey].dispose(); roots = mounted(); }
  if (!Array.isArray(roots) || roots.length !== 1 || !(roots[0] instanceof VStack)) return unavailable("requires one native VStack layout root");
  const original = roots[0];
  const scrolls: ScrollView[] = [];
  let invalidTree = false;
  function find(component: Component) {
    if (!component || typeof component.render !== "function") { invalidTree = true; return; }
    if (component instanceof ScrollView && component.primary) { scrolls.push(component); return; }
    const children = (component as {children?:Component[]}).children;
    for (const child of Array.isArray(children) ? children : []) find(child);
  }
  find(original);
  if (invalidTree) return unavailable("unsupported layout component shape");
  if (scrolls.length !== 1) return unavailable("requires one primary chat ScrollView");
  const scroll = scrolls[0];
  const document = Array.isArray(scroll.children) && scroll.children.length === 1 ? scroll.children[0] : undefined;
  if (!document || typeof document.render !== "function" ||
      !["getContentWidth", "scrollTo", "scrollToEnd"].every(key => typeof (scroll as any)[key] === "function") ||
      !Number.isFinite(scroll.scrollTop) || !Number.isFinite(scroll.viewportHeight) ||
      typeof scroll.isFollowingEnd !== "boolean") return unavailable("unsupported chat ScrollView shape");
  // Parse only after capability checks, so missing exports cannot crash startup.
  const stripColors = {
    light: { fg: parseColor("#454545"), bg: parseColor("#e4e4e4") },
    dark: { fg: parseColor("#c8c8c8"), bg: parseColor("#303238") },
  };
  let disposed = false;
  let generation = 0;
  let bookmark: { top: number; following: boolean } | undefined;
  let anchors: PromptAnchor[] = [];
  let top = 0;
  let height = 0;
  let renderedLabel: string | undefined;
  const nativeRender = document.render;
  const renderDescriptor = Object.getOwnPropertyDescriptor(document, "render");
  const nativeUpdateLayout = scroll.updateLayout;
  const updateLayoutDescriptor = Object.getOwnPropertyDescriptor(scroll, "updateLayout");
  function currentTop() {
    return scroll.isFollowingEnd ? Math.max(0, height - scroll.viewportHeight) : scroll.scrollTop;
  }
  function stripLabel() {
    top = currentTop();
    const current = precedingPrompt(anchors, top);
    const number = current ? anchors.indexOf(current) + 1 : 0;
    return current ? ` ↥ Prompt ${number}/${anchors.length} · ${current.label}  [click to jump]` : " Prompts · scroll into the conversation · /prompt-jump list";
  }
  function refreshLabel() {
    if (disposed || renderedLabel === undefined || renderedLabel === stripLabel()) return;
    renderedLabel = undefined;
    const renderer = tui as any;
    if (typeof renderer.requestViewRender === "function") renderer.requestViewRender();
    else tui.requestRender();
  }
  // Observe the host's render instead of rendering the transcript from the strip.
  // The strip precedes chat in the layout. If its label changed, one next frame
  // corrects it. Streaming output that does not change the label adds no frame.
  const observedRender = function(this: Component, width: number) {
    const lines = nativeRender.call(this, width);
    if (!disposed) {
      const collected = collectPrompts(document, width, labelFor, lines.length);
      anchors = collected.anchors;
      height = collected.height;
      refreshLabel();
    }
    return lines;
  };
  document.render = observedRender;
  // ScrollView updates its viewport after rendering the document. Recheck then
  // so height-only resize and follow-end clamping cannot leave the label stale.
  const observedUpdateLayout = function(this: ScrollView, contentHeight: number, viewportHeight: number, requestRender: () => void) {
    nativeUpdateLayout.call(this, contentHeight, viewportHeight, requestRender);
    refreshLabel();
  };
  if (typeof nativeUpdateLayout === "function") scroll.updateLayout = observedUpdateLayout;
  function snapshot(width = tui.terminal.columns) {
    document.render(scroll.getContentWidth(Math.max(1, width)));
    top = currentTop();
    return anchors;
  }
  function jump(target: PromptAnchor | undefined) {
    if (!target || disposed) return false;
    bookmark = { top: scroll.scrollTop, following: scroll.isFollowingEnd };
    scroll.scrollTo(target.row, { disableFollow: true });
    tui.requestRender();
    return true;
  }
  const strip: Component = {
    render(width) {
      if (disposed) return [];
      const text = stripLabel();
      renderedLabel = text;
      const line = truncateToWidth(text, Math.max(1, width), "…");
      return [theme.style(line + " ".repeat(Math.max(0, width - visibleWidth(line))), stripColors[theme.appearance])];
    },
    invalidate() {},
    handleMouse(event) {
      if (event.type !== "click" || event.button !== "left") return undefined;
      snapshot();
      jump(precedingPrompt(anchors, top));
      return { handled: true }; // No focus request: the editor retains keyboard focus.
    },
  };
  // View-only Pi frames reuse opaque components, including a plain strip.
  // A native layout node runs each layout pass. Give it a fresh one-row leaf so
  // scroll/selection frames update this label while reusing all chat output.
  const stripLayout = new VStack([]);
  const layoutNode = Symbol.for("@earendil-works/pi-tui/layout-node");
  const nativeStripLayout = (stripLayout as any)[layoutNode]?.bind(stripLayout);
  if (nativeStripLayout) (stripLayout as any)[layoutNode] = () => ({
    ...nativeStripLayout(),
    entries: [{ component: {
      render: (width: number) => strip.render(width),
      handleMouse: (event: any) => strip.handleMouse?.(event),
    }, basis: 1, minSize: 1, maxSize: 1, shrink: 0 }],
  });
  const wrapper = new VStack([
    { component: nativeStripLayout ? stripLayout : strip, basis: 1, minSize: 1, maxSize: 1, shrink: 0, visible: viewport => viewport.height >= 8 },
    { component: original, basis: 0, grow: 1, shrink: 1, minSize: 1 },
  ]);
  snapshot();
  tui.setLayoutRoot(wrapper);
  tui.requestRender();
  const control = {
    strip,
    get generation() { return generation; },
    get mounted() { return !disposed && mounted()?.[0] === wrapper; },
    prompts() { return snapshot(); },
    navigate(action: string) {
      snapshot();
      if (action === "end") { scroll.scrollToEnd(); tui.requestRender(); return true; }
      if (action === "back") {
        if (!bookmark) return false;
        const previous = bookmark; bookmark = undefined;
        if (previous.following) scroll.scrollToEnd(); else scroll.scrollTo(previous.top, { disableFollow: true });
        tui.requestRender(); return true;
      }
      return jump(navigationTarget(anchors, top, action));
    },
    jumpTo(index: number) { snapshot(); return jump(anchors[index]); },
    reset() { generation++; bookmark = undefined; anchors = []; },
    dispose() {
      if (disposed) return;
      disposed = true; generation++; bookmark = undefined;
      if (document.render === observedRender) {
        if (renderDescriptor) Object.defineProperty(document, "render", renderDescriptor);
        else delete (document as any).render;
      }
      if (scroll.updateLayout === observedUpdateLayout) {
        if (updateLayoutDescriptor) Object.defineProperty(scroll, "updateLayout", updateLayoutDescriptor);
        else delete (scroll as any).updateLayout;
      }
      // Never overwrite another extension's replacement root or a renderer remount.
      if (mounted()?.[0] === wrapper) tui.setLayoutRoot(original);
      tui.requestRender();
    },
  };
  (wrapper as any)[ownerKey] = control;
  return control;
}
