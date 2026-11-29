import { describe, expect, it } from "vitest";
import type { ActiveToolSnapshot, BridgeResult } from "../../src/excalidraw/ExcalidrawBridge";
import { DebugLogger } from "../../src/debug/DebugLogger";
import { DEFAULT_SETTINGS } from "../../src/settings/settings";
import { StylusController } from "../../src/stylus/StylusController";

const scheduler = {
  setTimeout: () => 1,
  clearTimeout: () => undefined,
};

class FakeContainer {
  readonly listeners = new Map<string, EventListener[]>();
  addEventListener(type: string, listener: EventListener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  removeEventListener(type: string, listener: EventListener): void {
    this.listeners.set(
      type,
      (this.listeners.get(type) ?? []).filter((candidate) => candidate !== listener)
    );
  }
  contains(): boolean {
    return true;
  }
  createDiv(): HTMLElement {
    throw new Error("The debug overlay must stay disabled in this test.");
  }
}

class FakeBridge {
  readonly savedTool: ActiveToolSnapshot = { type: "freedraw", lastActiveTool: "selection" };
  startCalls = 0;
  restoreCalls: ActiveToolSnapshot[] = [];
  startResult: BridgeResult<ActiveToolSnapshot> = { ok: true, value: this.savedTool };

  startTemporaryEraser(): BridgeResult<ActiveToolSnapshot> {
    this.startCalls += 1;
    return this.startResult;
  }
  currentSceneIds(): ReadonlySet<string> {
    return new Set();
  }
  eraseStrokeAt(): BridgeResult<void> {
    return { ok: true, value: undefined };
  }
  restoreTool(tool: ActiveToolSnapshot): BridgeResult<void> {
    this.restoreCalls.push(tool);
    return { ok: true, value: undefined };
  }
}

function create(
  settings = DEFAULT_SETTINGS,
  strategy: (typeof DEFAULT_SETTINGS)["eraserStrategy"] = "set-active-tool"
) {
  const container = new FakeContainer();
  const bridge = new FakeBridge();
  const leaf = { view: { containerEl: container } };
  const controller = new StylusController(
    leaf as never,
    bridge as never,
    () => ({ ...settings, eraserStrategy: strategy }),
    new DebugLogger(() => false),
    () => undefined,
    scheduler
  );
  return { bridge, container, controller };
}

function pen(type: "pointermove" | "pointerdown" | "pointerup" | "pointercancel", buttons: number) {
  return {
    type,
    pointerType: "pen",
    pointerId: 1,
    buttons: buttons === 1 ? (type === "pointerdown" ? 3 : 2) : buttons,
    button: 0,
    pressure: 0.5,
    clientX: 12,
    clientY: 18,
    timeStamp: 1,
    target: null,
    preventDefault: () => undefined,
  } as unknown as PointerEvent;
}

describe("StylusController lifecycle", () => {
  it("attaches one capture watcher set and removes it on disposal", () => {
    const { container, controller } = create();
    controller.attach();
    controller.attach();
    expect([...container.listeners.values()].map((listeners) => listeners.length)).toEqual([
      1, 1, 1, 1, 1,
    ]);
    controller.dispose();
    expect([...container.listeners.values()].map((listeners) => listeners.length)).toEqual([
      0, 0, 0, 0, 0,
    ]);
  });

  it.each(["pointerup", "pointercancel"] as const)("restores once on %s", (endEvent) => {
    const { bridge, controller } = create();
    controller["onPointerEvent"](pen("pointermove", 1));
    controller["onPointerEvent"](pen("pointerdown", 1));
    controller["onPointerEvent"](pen(endEvent, 0));
    controller["onPointerEvent"](pen(endEvent, 0));
    expect(bridge.startCalls).toBe(1);
    expect(bridge.restoreCalls).toEqual([bridge.savedTool]);
  });

  it("restores once when disposed during a temporary eraser stroke", () => {
    const { bridge, controller } = create();
    controller["onPointerEvent"](pen("pointermove", 1));
    controller["onPointerEvent"](pen("pointerdown", 1));
    controller.dispose();
    controller.dispose();
    expect(bridge.restoreCalls).toEqual([bridge.savedTool]);
  });

  it("does not restore when the bridge rejects the temporary switch", () => {
    const { bridge, controller } = create();
    bridge.startResult = { ok: false, code: "failed", message: "switch failed" };
    controller["onPointerEvent"](pen("pointermove", 1));
    controller["onPointerEvent"](pen("pointerdown", 1));
    controller["onPointerEvent"](pen("pointerup", 0));
    expect(bridge.startCalls).toBe(1);
    expect(bridge.restoreCalls).toEqual([]);
  });

  it("does not alter Excalidraw while test mode is enabled", () => {
    const { bridge, controller } = create({ ...DEFAULT_SETTINGS, stylusTestMode: true });
    controller["onPointerEvent"](pen("pointermove", 1));
    controller["onPointerEvent"](pen("pointerdown", 1));
    controller["onPointerEvent"](pen("pointerup", 0));
    expect(bridge.startCalls).toBe(0);
    expect(bridge.restoreCalls).toEqual([]);
  });

  it("blocks the barrel right-click that follows a pen event", () => {
    const { controller } = create();
    let blocked = false;
    controller["onPointerEvent"](pen("pointerdown", 1));
    controller["onPointerEvent"]({
      type: "contextmenu",
      pointerType: "",
      button: 2,
      buttons: 2,
      clientX: 12,
      clientY: 18,
      timeStamp: 50,
      target: null,
      preventDefault: () => {
        blocked = true;
      },
      stopPropagation: () => undefined,
      stopImmediatePropagation: () => undefined,
    } as unknown as PointerEvent);
    expect(blocked).toBe(true);
  });

  it("blocks the mouse right-click Android sends for a barrel tap", () => {
    const { controller } = create();
    let blocked = false;
    controller["onPointerEvent"]({
      type: "pointerdown",
      pointerType: "pen",
      pointerId: 1,
      buttons: 1,
      button: 0,
      pressure: 0,
      clientX: 12,
      clientY: 18,
      timeStamp: 10,
      target: null,
      preventDefault: () => undefined,
      stopImmediatePropagation: () => undefined,
    } as unknown as PointerEvent);
    controller["onPointerEvent"]({
      type: "contextmenu",
      pointerType: "mouse",
      button: 2,
      buttons: 2,
      clientX: 12,
      clientY: 18,
      timeStamp: 20,
      target: null,
      preventDefault: () => {
        blocked = true;
      },
      stopPropagation: () => undefined,
      stopImmediatePropagation: () => undefined,
    } as unknown as PointerEvent);
    expect(blocked).toBe(true);
  });

  it("leaves a mouse right-click alone", () => {
    const { controller } = create();
    let blocked = false;
    controller["onPointerEvent"]({
      type: "pointerdown",
      pointerType: "mouse",
      pointerId: 2,
      buttons: 2,
      button: 2,
      pressure: 0.5,
      clientX: 12,
      clientY: 18,
      timeStamp: 1,
      target: null,
      preventDefault: () => undefined,
    } as unknown as PointerEvent);
    controller["onPointerEvent"]({
      type: "contextmenu",
      pointerType: "mouse",
      button: 2,
      buttons: 2,
      clientX: 12,
      clientY: 18,
      timeStamp: 2,
      target: null,
      preventDefault: () => {
        blocked = true;
      },
      stopPropagation: () => undefined,
    } as unknown as PointerEvent);
    expect(blocked).toBe(false);
  });

  it("keeps temporary tools independent across two views", () => {
    const first = create();
    const second = create();
    first.controller["onPointerEvent"](pen("pointermove", 1));
    first.controller["onPointerEvent"](pen("pointerdown", 1));
    second.controller["onPointerEvent"](pen("pointermove", 1));
    second.controller["onPointerEvent"](pen("pointerdown", 1));
    first.controller["onPointerEvent"](pen("pointerup", 0));
    expect(first.bridge.restoreCalls).toEqual([first.bridge.savedTool]);
    expect(second.bridge.restoreCalls).toEqual([]);
    second.controller.dispose();
    expect(second.bridge.restoreCalls).toEqual([second.bridge.savedTool]);
  });
});
