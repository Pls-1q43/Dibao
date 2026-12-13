import { describe, expect, it } from "vitest";
import type { ArticleState } from "./api.js";
import { OnlineReaderState } from "./onlineReaderState.js";

const opened: ArticleState = {
  read: false,
  favorited: false,
  liked: true,
  readLater: true,
  hidden: false,
  notInterested: false,
  readingProgress: 0.75,
  interactionStatus: "reading",
  openedAt: 12,
  ignoredAt: null
};
const read: ArticleState = { ...opened, readLater: false, readingProgress: 0.9, interactionStatus: "read" };

const set = { kind: "favorite", value: true } as const;
const unset = { kind: "favorite", value: false } as const;
const complete = { kind: "progress", progress: 0.9 } as const;
const ack = (state: ArticleState) => ({ kind: "confirmed", state } as const);

function must(state: ArticleState | null): ArticleState {
  expect(state).not.toBeNull();
  return state!;
}

describe("online favorite and progress state", () => {
  it("preserves confirmed read and server-side read-later removal across a rejected unfavorite", () => {
    const states = new OnlineReaderState();
    const favorite = states.begin("a", { ...opened, favorited: true }, unset);
    const progress = states.begin("a", favorite.state, complete);
    const reading = must(states.finish(progress.receipt, progress.state, ack({ ...read, favorited: true })));
    expect(reading).toMatchObject({ favorited: false, readLater: false, readingProgress: 0.9, interactionStatus: "read" });
    expect(states.finish(favorite.receipt, reading, { kind: "rejected" })).toEqual({ ...read, favorited: true });
  });

  it("does not treat a pending favorite as confirmed when progress is unconfirmed", () => {
    const states = new OnlineReaderState();
    const progress = states.begin("a", opened, complete);
    const favorite = states.begin("a", progress.state, set);
    const savedOnlyOptimistically = must(states.finish(progress.receipt, favorite.state, { kind: "unconfirmed" }));
    expect(savedOnlyOptimistically).toEqual({ ...opened, favorited: true });
    expect(states.finish(favorite.receipt, savedOnlyOptimistically, { kind: "unconfirmed" })).toEqual(opened);
  });

  it("does not let an old progress snapshot clear a newer confirmed favorite", () => {
    const states = new OnlineReaderState();
    const progress = states.begin("a", opened, complete);
    const favorite = states.begin("a", progress.state, set);
    const shown = must(states.finish(favorite.receipt, favorite.state, ack({ ...read, favorited: true })));
    expect(states.finish(progress.receipt, shown, ack(read))).toEqual({ ...read, favorited: true });
  });

  it("does not let an old favorite snapshot undo complete reading", () => {
    const states = new OnlineReaderState();
    const favorite = states.begin("a", opened, set);
    const progress = states.begin("a", favorite.state, complete);
    const shown = must(states.finish(progress.receipt, progress.state, ack({ ...read, favorited: true })));
    expect(states.finish(favorite.receipt, shown, ack({ ...opened, favorited: true }))).toEqual({ ...read, favorited: true });
  });

  it("retains a later confirmed progress threshold and the real read flag", () => {
    const states = new OnlineReaderState();
    const quarter = { ...opened, readingProgress: 0.25 };
    const half = states.begin("a", quarter, { kind: "progress", progress: 0.5 });
    const full = states.begin("a", half.state, complete);
    const shown = must(states.finish(full.receipt, full.state, ack(read)));
    expect(shown).toEqual(read);
    expect(states.finish(half.receipt, shown, ack({ ...opened, readingProgress: 0.5 }))).toEqual(read);
  });

  it("uses the normal full snapshot when no other update overlaps", () => {
    const states = new OnlineReaderState();
    const f = states.begin("a", opened, set);
    const server = { ...read, favorited: true, liked: false };
    expect(states.finish(f.receipt, f.state, ack(server))).toBe(server);
  });

  it("leaves an unrelated state update in place and never replays a cleared session token", () => {
    const states = new OnlineReaderState();
    const favorite = states.begin("a", opened, set);
    const external = { ...favorite.state, liked: false };
    expect(states.finish(favorite.receipt, external, { kind: "rejected" })).toEqual({ ...opened, liked: false });
    const old = states.begin("a", opened, set);
    const other = states.begin("b", opened, complete);
    states.clear();
    expect(states.finish(old.receipt, old.state, ack({ ...opened, favorited: true }))).toBeNull();
    expect(states.finish(other.receipt, other.state, ack(read))).toBeNull();
  });

  it("does not re-add an article after a separately applied destructive action", () => {
    const states = new OnlineReaderState();
    const progress = states.begin("a", opened, complete);
    expect(states.finish(progress.receipt, { ...opened, notInterested: true }, ack(read))).toBeNull();
  });
});

const pristine: ArticleState = {
  ...opened, liked: false, readLater: false, readingProgress: 0, openedAt: null, interactionStatus: "unseen"
};
const open = { kind: "open", at: 100 } as const;
const openedNow: ArticleState = { ...pristine, openedAt: 101, interactionStatus: "opened" };

describe("online open receipts", () => {
  it.each(["confirmed", "rejected", "unconfirmed"] as const)(
    "leaves confirmed progress and cancellation in place after an open is %s", (outcome) => {
      const states = new OnlineReaderState();
      const before = { ...opened, openedAt: null, favorited: true };
      const selected = states.begin("a", before, open);
      const progress = states.begin("a", selected.state, complete);
      const readNow = { ...read, openedAt: 125, favorited: true };
      const progressed = must(states.finish(progress.receipt, progress.state, ack(readNow)));
      const favorite = states.begin("a", progressed, unset);
      const settled = must(states.finish(favorite.receipt, favorite.state, ack({ ...readNow, favorited: false })));
      const later = outcome === "confirmed" ? ack({ ...before, openedAt: 101 }) : { kind: outcome };
      expect(states.finish(selected.receipt, settled, later)).toEqual({ ...readNow, favorited: false });
    }
  );

  it.each(["confirmed", "unconfirmed"] as const)(
    "does not promote an outstanding favorite or progress when open is %s", (outcome) => {
      const states = new OnlineReaderState();
      const selected = states.begin("a", pristine, open);
      const favorite = states.begin("a", selected.state, set);
      const progress = states.begin("a", favorite.state, complete);
      const later = outcome === "confirmed" ? ack({ ...openedNow, favorited: true, readingProgress: 0.9 }) : { kind: outcome };
      const shown = must(states.finish(selected.receipt, progress.state, later));
      expect(shown).toMatchObject({ favorited: true, readingProgress: 0.9 });
      const noFavorite = must(states.finish(favorite.receipt, shown, { kind: "rejected" }));
      expect(noFavorite).toMatchObject({ favorited: false, readingProgress: 0.9 });
      expect(states.finish(progress.receipt, noFavorite, { kind: "unconfirmed" })).toEqual(outcome === "confirmed" ? openedNow : pristine);
    }
  );

  it("uses the server snapshot for isolated normal opening and supports a direct link with no prior state", () => {
    const states = new OnlineReaderState();
    const selected = states.begin("a", pristine, open);
    expect(selected.state).toMatchObject({ openedAt: 100, interactionStatus: "opened" });
    expect(states.finish(selected.receipt, selected.state, ack(openedNow))).toBe(openedNow);
    const direct = states.begin("b", null, open);
    expect(direct.state).toBeNull();
    const detail = must(states.receiveInitialDetail("b", pristine));
    expect(detail).toMatchObject({ openedAt: 100, interactionStatus: "opened" });
    expect(states.finish(direct.receipt, detail, ack(openedNow))).toEqual(openedNow);
    const missing = states.begin("c", null, open);
    expect(states.finish(missing.receipt, undefined, { kind: "unconfirmed" })).toBeNull();
    expect(states.receiveInitialDetail("c", pristine)).toBeNull();
  });

  it("keeps a later explicit reading state and retires obsolete open tokens on a scope change or session reset", () => {
    const states = new OnlineReaderState();
    const selected = states.begin("a", pristine, open);
    const marked: ArticleState = { ...selected.state, read: true, readingProgress: 1, interactionStatus: "read" };
    expect(states.finish(selected.receipt, marked, ack(openedNow))).toMatchObject({
      read: true, readingProgress: 1, interactionStatus: "read", openedAt: 101
    });
    const oldScope = states.begin("b", pristine, open);
    states.discardOpens();
    expect(states.finish(oldScope.receipt, marked, ack(openedNow))).toBeNull();
    const oldSession = states.begin("b", pristine, open);
    states.clear();
    const newSession = states.begin("b", pristine, open);
    expect(states.finish(oldSession.receipt, marked, ack(openedNow))).toBeNull();
    expect(states.finish(newSession.receipt, newSession.state, { kind: "rejected" })).toEqual(pristine);
  });
});
