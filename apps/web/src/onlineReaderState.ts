import type { ArticleState } from "./api.js";
import { articleInteractionStatusForState } from "./articleListState.js";
import { optimisticOpenedState, optimisticReadProgressState, optimisticStateForArticleAction } from "./app/shared.js";

type OpenChange = { kind: "open"; at: number };

type Change =
  | OpenChange
  | { kind: "favorite"; value: boolean }
  | { kind: "progress"; progress: number };

type Receipt = { articleId: string; sequence: number; change: Change };

type Outcome =
  | { kind: "confirmed"; state: ArticleState }
  | { kind: "rejected" | "unconfirmed" };

type ArticleChanges = {
  confirmed: ArticleState | null;
  visible: ArticleState | null;
  opening: Receipt | null;
  openedByLaterState: boolean;
  pending: Set<Receipt>;
  overlapping: boolean;
  favorite: boolean;
  progress: boolean;
  favoriteAck: number;
  otherReadLaterChange: boolean;
};

// A full response describes the server when that request finished, not the order
// in which the tab receives it. Once requests overlap, accept only the part
// each acknowledgement can confirm, then render the still-pending changes.
export class OnlineReaderState {
  private nextSequence = 0;
  private articles = new Map<string, ArticleChanges>();

  begin(articleId: string, current: ArticleState, change: Change): { receipt: Receipt; state: ArticleState };
  begin(articleId: string, current: ArticleState | null, change: OpenChange): { receipt: Receipt; state: ArticleState | null };
  begin(articleId: string, current: ArticleState | null, change: Change) {
    let entry = this.articles.get(articleId);
    if (!entry || (current && !this.observeOtherChange(entry, current))) {
      entry = {
        confirmed: current,
        visible: current,
        opening: null,
        openedByLaterState: false,
        pending: new Set(),
        overlapping: false,
        favorite: false,
        progress: false,
        favoriteAck: 0,
        otherReadLaterChange: false
      };
      this.articles.set(articleId, entry);
    } else {
      entry.overlapping = true;
    }

    const receipt: Receipt = { articleId, sequence: ++this.nextSequence, change };
    entry.pending.add(receipt);
    if (change.kind === "open") {
      entry.opening = receipt;
      entry.openedByLaterState = false;
    }
    entry.favorite ||= change.kind === "favorite";
    entry.progress ||= change.kind === "progress";
    return { receipt, state: this.project(entry) };
  }

  receiveInitialDetail(articleId: string, state: ArticleState): ArticleState | null {
    const entry = this.articles.get(articleId);
    if (!entry?.opening || entry.confirmed) return null;
    entry.confirmed = state;
    entry.overlapping = true;
    entry.openedByLaterState = state.openedAt != null;
    return this.project(entry);
  }

  // A confirmed scope command already clears local overlays and refreshes the
  // list. An older open acknowledgement cannot seed that fresh view again.
  discardOpens(): void {
    for (const [articleId, entry] of this.articles) {
      if (!entry.opening) continue;
      entry.pending.delete(entry.opening);
      entry.opening = null;
      if (!entry.pending.size) this.articles.delete(articleId);
    }
  }

  finish(receipt: Receipt, current: ArticleState | undefined, outcome: Outcome): ArticleState | null {
    const entry = this.articles.get(receipt.articleId);
    if (!entry || !entry.pending.delete(receipt)) return null;
    if (current && !this.observeOtherChange(entry, current)) {
      this.articles.delete(receipt.articleId);
      return null;
    }

    if (outcome.kind === "confirmed") {
      if (!entry.overlapping || !entry.confirmed) {
        this.articles.delete(receipt.articleId);
        return outcome.state;
      }
      this.accept(entry, receipt, outcome.state);
    }
    // Rejection and an unknown receipt both remove this optimistic layer. Only
    // a successful response advances confirmed state; neither case is a retry.
    if (entry.opening === receipt) entry.opening = null;
    const result = this.project(entry);
    if (!entry.pending.size) this.articles.delete(receipt.articleId);
    return result;
  }

  clear(): void {
    this.articles.clear();
  }

  private observeOtherChange(entry: ArticleChanges, current: ArticleState): boolean {
    const { visible, confirmed, opening } = entry;
    if (current === visible) return true;
    if ((current.notInterested && !visible?.notInterested) || (current.hidden && !visible?.hidden)) {
      return false;
    }
    entry.overlapping = true;
    entry.otherReadLaterChange ||= !!visible && current.readLater !== visible.readLater;
    // A different snapshot may still carry our optimistic openedAt unchanged.
    // Only a separately observed value is evidence for this field.
    const carriesPendingOpen = !!opening && !!visible && current.openedAt === visible.openedAt;
    if (opening && !carriesPendingOpen && current.openedAt != null) entry.openedByLaterState = true;
    entry.confirmed = normalize({
      ...current,
      ...(entry.favorite && confirmed ? { favorited: confirmed.favorited } : {}),
      ...(entry.progress && confirmed ? {
        read: confirmed.read,
        readingProgress: confirmed.readingProgress,
        openedAt: confirmed.openedAt
      } : {}),
      ...(carriesPendingOpen && confirmed ? {
        openedAt: confirmed.openedAt,
        ignoredAt: current.ignoredAt === visible?.ignoredAt ? confirmed.ignoredAt : current.ignoredAt
      } : {})
    });
    return true;
  }

  private accept(entry: ArticleChanges, receipt: Receipt, state: ArticleState): void {
    const previous = entry.confirmed;
    if (!previous) return;
    if (receipt.change.kind === "open") {
      if (!entry.openedByLaterState) {
        entry.confirmed = normalize({ ...previous, openedAt: state.openedAt, ignoredAt: state.ignoredAt });
      }
    } else if (receipt.change.kind === "favorite") {
      if (receipt.sequence < entry.favoriteAck) return;
      entry.favoriteAck = receipt.sequence;
      entry.confirmed = normalize({
        ...previous,
        favorited: state.favorited,
        interactionStatus: state.interactionStatus,
        ignoredAt: state.ignoredAt
      });
    } else {
      if (entry.opening && receipt.sequence > entry.opening.sequence && state.openedAt != null) {
        entry.openedByLaterState = true;
      }
      const clearsReadLater = receipt.change.progress >= 0.9 && !state.readLater && !entry.otherReadLaterChange;
      entry.confirmed = normalize({
        ...previous,
        read: previous.read || state.read,
        readingProgress: Math.max(previous.readingProgress, state.readingProgress),
        openedAt: state.openedAt ?? previous.openedAt,
        ignoredAt: state.ignoredAt,
        readLater: clearsReadLater ? false : previous.readLater
      });
    }
  }

  private project(entry: ArticleChanges): ArticleState | null {
    let state = entry.confirmed;
    if (!state) return null;
    for (const { sequence, change } of entry.pending) {
      if (change.kind === "open") {
        if (!entry.openedByLaterState && !state.notInterested && !state.hidden) {
          state = { ...optimisticOpenedState(state), openedAt: change.at };
        }
      } else if (change.kind === "favorite") {
        if (sequence > entry.favoriteAck && state.favorited !== change.value) {
          state = optimisticStateForArticleAction("favorite", state);
        }
      } else if (change.progress > state.readingProgress) {
        state = optimisticReadProgressState(state, change.progress);
      }
    }
    entry.visible = state;
    return state;
  }
}

function normalize(state: ArticleState): ArticleState {
  const status = state.notInterested
    ? "ignored"
    : articleInteractionStatusForState({ ...state, interactionStatus: undefined });
  return {
    ...state,
    interactionStatus: status === "unseen" && state.interactionStatus === "seen" ? "seen" : status
  };
}
