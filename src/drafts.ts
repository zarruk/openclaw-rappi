import { randomUUID } from 'node:crypto';
import type { Draft, DraftRequest, DraftStatus } from './types.js';

const drafts = new Map<string, Draft>();

export function createDraft(request: DraftRequest): Draft {
  const now = new Date().toISOString();
  const draft: Draft = {
    id: randomUUID(),
    status: 'created',
    request: {
      ...request,
      safety: { requireHumanFinalCheckout: true, restrictedItemsAllowed: false, ...(request.safety || {}) },
      preferences: request.preferences || {},
    },
    summary: {
      items: request.items.map((item) => ({ name: item.name, quantity: item.quantity, notes: item.notes, status: 'requested' })),
      missing: [],
      substitutions: [],
      totals: {},
      warnings: [],
    },
    createdAt: now,
    updatedAt: now,
    logs: [],
  };
  drafts.set(draft.id, draft);
  return draft;
}

export function getDraft(id: string): Draft | undefined {
  return drafts.get(id);
}

export function updateDraft(id: string, patch: Partial<Draft>): Draft {
  const draft = drafts.get(id);
  if (!draft) throw new Error(`Draft not found: ${id}`);
  Object.assign(draft, patch, { updatedAt: new Date().toISOString() });
  drafts.set(id, draft);
  return draft;
}

export function setStatus(id: string, status: DraftStatus, message?: string): Draft {
  const draft = getDraft(id);
  if (!draft) throw new Error(`Draft not found: ${id}`);
  draft.status = status;
  draft.updatedAt = new Date().toISOString();
  if (message) draft.logs.push(`${new Date().toISOString()} ${message}`);
  return draft;
}

export function appendLog(id: string, message: string): void {
  const draft = getDraft(id);
  if (!draft) return;
  draft.logs.push(`${new Date().toISOString()} ${message}`);
  draft.updatedAt = new Date().toISOString();
}
