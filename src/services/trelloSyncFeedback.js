/**
 * In-memory record of Trello writes that did not reach Trello.
 * The UI host subscribes and shows a toast plus a details modal.
 */

const failures = new Map();
const listeners = new Set();

function emit(event) {
  listeners.forEach((listener) => {
    listener(event);
  });
}

function sanitize(text) {
  return String(text).replace(/\b(key|token)=[^&\s'"]+/gi, '$1=…');
}

function extractRawError(err) {
  const data = err?.response?.data;
  if (typeof data === 'string' && data.trim()) return data.trim();
  if (data && typeof data === 'object') {
    const message = data.message || data.error;
    if (typeof message === 'string' && message.trim()) return message.trim();
    try {
      return JSON.stringify(data);
    } catch {
      return '';
    }
  }
  if (typeof err?.message === 'string' && err.message.trim()) return err.message.trim();
  return 'Unknown error';
}

export function formatTrelloError(err) {
  const status = err?.response?.status ?? null;
  const raw = sanitize(extractRawError(err));
  const networkError = !err?.response && /network error/i.test(err?.message || '');

  let headline = raw || 'Trello sync failed.';
  if (networkError) {
    headline = 'Could not reach Trello. Check your connection, then retry.';
  } else if (status === 401) {
    headline = 'Trello rejected the API key or token. Reconnect Trello in Settings, then retry.';
  } else if (status === 403) {
    headline = 'Trello refused this update. The token may not have permission to edit this board.';
  } else if (status === 404) {
    headline = 'Trello could not find that card or list. It may have been deleted.';
  } else if (status === 429) {
    headline = 'Trello rate limit reached. Wait a moment, then retry.';
  } else if (status && !/^request failed with status code/i.test(raw)) {
    headline = `Trello returned HTTP ${status}: ${raw}`;
  } else if (status) {
    headline = `Trello returned HTTP ${status}.`;
  }

  return {
    status,
    headline,
    message: raw && raw !== headline ? raw : '',
  };
}

export function subscribeTrelloSyncFeedback(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getTrelloSyncFailure(id) {
  return failures.get(id) || null;
}

export function listTrelloSyncFailures() {
  return Array.from(failures.values());
}

export function reportTrelloSyncFailure({
  action,
  title,
  summary,
  successSummary,
  detail,
  error,
  retry,
}) {
  const id = `trello-sync-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  failures.set(id, {
    id,
    action,
    title: title || 'Trello sync failed',
    summary,
    successSummary: successSummary || 'Trello updated.',
    detail: Array.isArray(detail) ? detail : [],
    error: formatTrelloError(error),
    retry,
    createdAt: Date.now(),
    lastAttemptAt: null,
    retrying: false,
  });
  emit({ type: 'reported', id });
  return id;
}

export async function retryTrelloSyncFailure(id) {
  const record = failures.get(id);
  if (!record || record.retrying || typeof record.retry !== 'function') return;

  const { successSummary } = record;
  record.retrying = true;
  emit({ type: 'change', id });

  try {
    await record.retry();
    failures.delete(id);
    emit({ type: 'resolved', id, successSummary });
  } catch (err) {
    console.error('[TrelloSync] Retry failed:', err);
    const current = failures.get(id);
    if (!current) return;
    current.retrying = false;
    current.lastAttemptAt = Date.now();
    current.error = formatTrelloError(err);
    emit({ type: 'change', id });
  }
}

export function dismissTrelloSyncFailure(id) {
  if (!failures.delete(id)) return;
  emit({ type: 'dismissed', id });
}
