/** FIX A — a failed clipboard write must not look like a successful copy.
 *  Minimal linkedom + React root so the hover-copy corner's state transition
 *  can be observed without a browser. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { CopyCorner } from "../components/md-blocks.tsx";

it("shows failure feedback when both clipboard paths refuse the write", async () => {
  const dom = parseHTML("<!doctype html><html><body><div id='root'></div></body></html>");
  dom.window.setTimeout = globalThis.setTimeout;
  dom.window.clearTimeout = globalThis.clearTimeout;
  const globals: Record<string, unknown> = {
    window: dom.window, self: dom.window, document: dom.document,
    HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node,
    MutationObserver: dom.window.MutationObserver,
    navigator: { clipboard: { writeText: async () => { throw new Error("denied"); } } },
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) {
    // `navigator` is a getter-only global on modern Node: defineProperty is
    // the only way to replace it (Object.assign throws).
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  const doc = dom.document as unknown as { execCommand?: () => boolean };
  const originalExec = doc.execCommand;
  doc.execCommand = () => false;
  const errors: string[] = [];
  const originalError = console.error;
  console.error = (...args: unknown[]) => { errors.push(args.map(String).join(" ")); };
  const root = createRoot(dom.document.querySelector("#root")! as never);
  try {
    await act(async () => root.render(<CopyCorner getText={() => "const x = 1;"} label="Copy code" />));
    const button = dom.document.querySelector("[data-testid='md-copy']")!;
    assert.equal(button.getAttribute("aria-label"), "Copy code", "idle state keeps the normal label");
    assert.equal(button.getAttribute("data-copy-state"), "idle");
    await act(async () => { button.dispatchEvent(new dom.window.Event("click", { bubbles: true })); });
    assert.equal(button.getAttribute("aria-label"), "Copy failed", "failure is visible, not a false 'Copied'");
    assert.equal(button.getAttribute("data-copy-state"), "failed");
    assert.deepEqual(errors, [], "the failure path logs no console errors");
  } finally {
    await act(async () => root.unmount());
    if (originalExec) doc.execCommand = originalExec; else delete doc.execCommand;
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    console.error = originalError;
  }
});
