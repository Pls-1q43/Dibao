import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ArticleState } from "./api.js";
import { ProgressFeedback } from "./progressFeedback.js";

const state = (readingProgress: number): ArticleState => ({
  readingProgress, read: false, favorited: false, hidden: false, liked: false, readLater: false,
  notInterested: false, openedAt: 1, ignoredAt: null
});

describe("online progress receipt hints", () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => store.get(key),
      setItem: (key: string, value: string) => store.set(key, value),
      removeItem: (key: string) => store.delete(key)
    });
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  it("separates a missing reply from a rejection and settles only with sufficient server progress", () => {
    const page = new ProgressFeedback("one");
    const checkpoint = page.begin("a", 0.5);
    expect(page.notice("a")).toBeNull();
    const reopened = new ProgressFeedback("one");
    reopened.confirmed("a", state(0.25));
    expect(reopened.notice("a")).toMatchObject({ progress: 0.5, busy: false });
    expect(new ProgressFeedback("two").notice("a")).toBeNull();
    expect(reopened.notice("b")).toBeNull();
    page.failed(checkpoint, true);
    expect(reopened.notice("a")?.busy).toBe(true);
    reopened.confirmed("a", state(0.5));
    expect(store.size).toBe(0);
  });

  it("does not restore a late rejection after a higher save or a reset", () => {
    const page = new ProgressFeedback("one");
    const low = page.begin("a", 0.25);
    page.begin("a", 0.5);
    page.confirmed("a", state(0.5));
    page.failed(low, true);
    expect(page.notice("a")).toBeNull();
    const high = page.begin("a", 0.75);
    page.confirmed("a", { ...state(0), notInterested: true });
    page.failed(high, true);
    expect(store.size).toBe(0);
  });

  it("retains the higher warning across a late lower success and expires old entries", () => {
    vi.useFakeTimers();
    const page = new ProgressFeedback("one");
    const high = page.begin("a", 0.5);
    page.failed(high, true);
    page.begin("a", 0.25);
    page.confirmed("a", state(0.25));
    expect(page.notice("a")?.busy).toBe(true);
    vi.advanceTimersByTime(86_400_001);
    expect(page.notice("a")).toBeNull();
  });

  it("remains usable with blocked storage and never shares an unscoped hint", () => {
    vi.stubGlobal("localStorage", undefined);
    for (const scope of ["one", undefined]) {
      const page = new ProgressFeedback(scope);
      page.failed(page.begin("a", 0.5), true);
      expect(page.notice("a")?.busy).toBe(true);
      expect(new ProgressFeedback(scope).notice("a")).toBeNull();
      page.clear();
      expect(page.notice("a")).toBeNull();
    }
  });
});
