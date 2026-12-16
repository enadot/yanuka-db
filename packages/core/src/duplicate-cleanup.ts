import type { ContactSummary, Ulid } from '@yanuka/types';
import type { DuplicatePair } from './repository.js';

/** The reason strings both repositories attach to a `DuplicatePair`. */
export const DUPLICATE_REASON = {
  phone: 'אותו מספר טלפון',
  email: 'אותה כתובת אימייל',
  name: 'שם זהה',
} as const;

/** One person held more than once: the record that stays, and the ones merged into it. */
export interface CleanupGroup {
  keep: ContactSummary;
  merge: ContactSummary[];
}

/**
 * Whether a pair is safe to merge without a person looking at it.
 *
 * Only an identical name *and* a shared phone or email. Either signal alone
 * is not enough: a shared number is often a family's home line (a father and
 * son), and an identical name is common (`כהן`). Everything else stays on the
 * screen for a manual decision.
 */
export function isCertainDuplicate(pair: DuplicatePair): boolean {
  const reasons = new Set(pair.reasons);
  return (
    reasons.has(DUPLICATE_REASON.name) &&
    (reasons.has(DUPLICATE_REASON.phone) || reasons.has(DUPLICATE_REASON.email))
  );
}

/** How much a summary holds; the richer record is the one kept. */
function richness(contact: ContactSummary): number {
  return (
    [
      contact.prefix,
      contact.profession,
      contact.role,
      contact.city,
      contact.country,
      contact.primaryPhone,
    ].filter((value) => value != null && value !== '').length +
    contact.tags.length +
    (contact.isFavorite ? 1 : 0)
  );
}

/**
 * Group the certain pairs into people and choose who stays in each group.
 *
 * Pairs chain (A=B, B=C), so groups are connected components: three copies
 * of one person become one record, not two. The kept record is the favorite,
 * then the richest, then the oldest (ULIDs sort by creation time), so a
 * cleanup never prefers a bare re-import over the original entry.
 */
export function planDuplicateCleanup(pairs: readonly DuplicatePair[]): CleanupGroup[] {
  const parent = new Map<Ulid, Ulid>();
  const contacts = new Map<Ulid, ContactSummary>();
  const find = (id: Ulid): Ulid => {
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root)!;
    parent.set(id, root);
    return root;
  };
  const add = (contact: ContactSummary) => {
    if (!parent.has(contact.id)) {
      parent.set(contact.id, contact.id);
      contacts.set(contact.id, contact);
    }
  };

  for (const pair of pairs) {
    if (!isCertainDuplicate(pair)) continue;
    add(pair.first);
    add(pair.second);
    const a = find(pair.first.id);
    const b = find(pair.second.id);
    if (a !== b) parent.set(a < b ? b : a, a < b ? a : b);
  }

  const components = new Map<Ulid, ContactSummary[]>();
  for (const id of parent.keys()) {
    const root = find(id);
    const members = components.get(root) ?? [];
    members.push(contacts.get(id)!);
    components.set(root, members);
  }

  const groups: CleanupGroup[] = [];
  for (const members of components.values()) {
    if (members.length < 2) continue;
    const ordered = [...members].sort(
      (a, b) =>
        Number(b.isFavorite) - Number(a.isFavorite) ||
        richness(b) - richness(a) ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
    const [keep, ...merge] = ordered;
    groups.push({ keep: keep!, merge });
  }
  return groups.sort((a, b) => a.keep.displayName.localeCompare(b.keep.displayName, 'he'));
}
