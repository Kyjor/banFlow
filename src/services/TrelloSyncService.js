import axios from 'axios';
import { tauriInvoke } from '../utils/tauri';
import NodeService from './NodeService';
import TagController from '../api/tag/TagController';
import { reportTrelloSyncFailure } from './trelloSyncFeedback';

const TRELLO_API = 'https://api.trello.com/1';

const TRELLO_LABEL_COLORS = [
  'green',
  'yellow',
  'orange',
  'red',
  'purple',
  'blue',
  'sky',
  'lime',
  'pink',
  'black',
];

/** banFlow tags are Trello label names (string[]). */
export function trelloLabelsToTagNames(labels) {
  if (!Array.isArray(labels)) return [];
  return labels
    .map((label) => (typeof label === 'string' ? label : label?.name))
    .filter(Boolean);
}

export function normalizeTagNames(value) {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => (typeof item === 'string' ? item : item?.name))
    .filter(Boolean);
}

let boardLabelsCache = { boardId: null, labels: null, fetchedAt: 0 };
const BOARD_LABELS_CACHE_MS = 60_000;

export function getTrelloAuth() {
  const key = localStorage.getItem('trelloKey');
  const token = localStorage.getItem('trelloToken');
  if (!key || !token) return null;
  return { key, token };
}

function getProjectName() {
  return localStorage.getItem('currentProject') || '';
}

async function fetchParents() {
  const projectName = getProjectName();
  if (!projectName) return {};
  return (await tauriInvoke('api:getParents', { projectName })) || {};
}

function trelloCardId(node) {
  return node?.trello?.id || node?.trello?.idCard;
}

function trelloListId(parent) {
  return parent?.trello?.id;
}

function readTrelloPos(entity) {
  const raw = entity?.trello?.pos ?? entity?.pos;
  const pos = typeof raw === 'number' ? raw : Number(raw);
  return Number.isFinite(pos) ? pos : null;
}

/** Position between neighbors. Null means the gap is too small and the list should be rebalanced. */
export function positionBetween(beforePos, afterPos) {
  const before = Number.isFinite(beforePos) ? beforePos : null;
  const after = Number.isFinite(afterPos) ? afterPos : null;
  const minGap = 0.01;
  if (before == null && after == null) return 65536;
  if (before == null) {
    if (after <= minGap) return null;
    return after / 2;
  }
  if (after == null) return before + 65536;
  if (after <= before + minGap) return null;
  return (before + after) / 2;
}

function buildAuthQuery(trelloAuth) {
  return `key=${trelloAuth.key}&token=${trelloAuth.token}`;
}

async function getTrelloBoardId() {
  try {
    const settings = await tauriInvoke('api:getProjectSettings');
    return settings?.trello?.id || null;
  } catch {
    return null;
  }
}

async function fetchBoardLabels(boardId, trelloAuth) {
  if (
    boardLabelsCache.boardId === boardId &&
    boardLabelsCache.labels &&
    Date.now() - boardLabelsCache.fetchedAt < BOARD_LABELS_CACHE_MS
  ) {
    return boardLabelsCache.labels;
  }
  const url = `${TRELLO_API}/boards/${boardId}/labels?${buildAuthQuery(trelloAuth)}`;
  const { data } = await axios.get(url, {
    headers: { Accept: 'application/json' },
  });
  boardLabelsCache = { boardId, labels: data, fetchedAt: Date.now() };
  return data;
}

async function createBoardLabel(boardId, name, trelloAuth) {
  const color =
    TRELLO_LABEL_COLORS[Math.floor(Math.random() * TRELLO_LABEL_COLORS.length)];
  const url = `${TRELLO_API}/labels?${buildAuthQuery(trelloAuth)}&name=${encodeURIComponent(name)}&color=${color}&idBoard=${boardId}`;
  const { data } = await axios.post(url, {}, {
    headers: { Accept: 'application/json' },
  });
  boardLabelsCache.labels = null;
  return data;
}

/** Resolve banFlow tag names to Trello label ids (create missing labels on the board). */
async function resolveTagNamesToLabelIds(tagNames, trelloAuth) {
  const boardId = await getTrelloBoardId();
  if (!boardId || !tagNames?.length) return '';

  const boardLabels = await fetchBoardLabels(boardId, trelloAuth);
  const ids = [];

  for (const name of tagNames) {
    let match = boardLabels.find((label) => label.name === name);
    if (!match) {
      try {
        match = await createBoardLabel(boardId, name, trelloAuth);
        boardLabels.push(match);
      } catch (err) {
        console.warn('[TrelloSyncService] Could not create Trello label:', name, err);
      }
    }
    if (match?.id) ids.push(match.id);
  }

  return ids.join(',');
}

const PROPERTY_LABELS = {
  title: 'title',
  timeSpent: 'time spent',
  description: 'description',
  dueDate: 'due date',
  startDate: 'start date',
  tags: 'tags',
  labels: 'tags',
};

function previewSyncValue(property, value) {
  if (property === 'tags' || property === 'labels') {
    return normalizeTagNames(value).join(', ') || '(none)';
  }
  if (value == null || value === '') return '(empty)';
  const text = String(value);
  return text.length > 180 ? `${text.slice(0, 180)}…` : text;
}

function labelUpdatesFromCard(card) {
  const labels = card?.labels || [];
  return {
    tags: trelloLabelsToTagNames(labels),
    labels,
  };
}

async function syncTrelloLabelsToGlobalTags(card) {
  const labels = card?.labels;
  if (!Array.isArray(labels)) return;

  const existing = await TagController.getTags();
  const existingTitles = new Set(
    (existing || []).map((t) => t.title || t.id),
  );

  for (const label of labels) {
    const name = label?.name;
    if (!name) continue;
    const color = label.color || '';
    if (!existingTitles.has(name)) {
      await TagController.addTag(name, color);
      existingTitles.add(name);
    } else if (color) {
      await TagController.updateTagColor(name, color);
    }
  }
}

/**
 * Push a single node property change to Trello (Electron NodeService parity).
 */
export async function syncNodePropertyToTrello(
  node,
  propertyToUpdate,
  newValue,
  trelloAuth = getTrelloAuth(),
  options = {},
) {
  const report = options.report !== false;
  const propertyLabel = PROPERTY_LABELS[propertyToUpdate] || propertyToUpdate;
  const cardTitle = node?.title || 'card';

  if (!trelloAuth?.key || !trelloAuth?.token || !node) {
    if (!report) throw new Error('Trello is not connected.');
    return node;
  }

  const cardId = trelloCardId(node);
  if (!cardId) {
    if (!report) throw new Error('This card is not linked to Trello.');
    return node;
  }

  const parents = await fetchParents();
  const parent = parents[node.parent];
  if (!parent?.trello) {
    if (!report) throw new Error('This column is not linked to a Trello list.');
    return node;
  }

  try {
    const params = [];

    if (propertyToUpdate === 'title') {
      params.push(`name=${encodeURIComponent(newValue)}`);
    }
    if (propertyToUpdate === 'timeSpent') {
      const currentDesc = node.trello?.desc || node.description || '';
      const newDesc = NodeService.setBanflowTimeSpentInDescription(
        currentDesc,
        newValue,
      );
      params.push(`desc=${encodeURIComponent(newDesc)}`);
    }
    if (propertyToUpdate === 'description') {
      const { description: cleanedDesc } =
        NodeService.extractBanflowTimeSpentFromDescription(newValue);
      const newDesc = NodeService.setBanflowTimeSpentInDescription(
        cleanedDesc,
        node.timeSpent || 0,
      );
      params.push(`desc=${encodeURIComponent(newDesc)}`);
    }
    if (propertyToUpdate === 'dueDate') {
      params.push(`due=${encodeURIComponent(newValue ?? '')}`);
    }
    if (propertyToUpdate === 'startDate') {
      params.push(`start=${encodeURIComponent(newValue ?? '')}`);
    }
    if (propertyToUpdate === 'tags' && Array.isArray(newValue)) {
      const tagNames = normalizeTagNames(newValue);
      const labelIds = await resolveTagNamesToLabelIds(tagNames, trelloAuth);
      params.push(`idLabels=${labelIds}`);
    } else if (propertyToUpdate === 'labels' && Array.isArray(newValue)) {
      const hasIds = newValue.some((item) => item && typeof item === 'object' && item.id);
      if (hasIds) {
        const labelIds = newValue.map((label) => label.id).filter(Boolean).join(',');
        params.push(`idLabels=${labelIds}`);
      } else {
        const tagNames = normalizeTagNames(newValue);
        const labelIds = await resolveTagNamesToLabelIds(tagNames, trelloAuth);
        params.push(`idLabels=${labelIds}`);
      }
    }

    if (params.length === 0) return node;

    const url = `${TRELLO_API}/cards/${cardId}?${buildAuthQuery(trelloAuth)}&${params.join('&')}`;

    const { data: card } = await axios.put(url, {}, {
      headers: { Accept: 'application/json' },
    });

    const projectName = getProjectName();
    if (!projectName) return node;

    const updates = { trello: card };
    if (propertyToUpdate === 'tags' || propertyToUpdate === 'labels') {
      Object.assign(updates, labelUpdatesFromCard(card));
    }
    if (propertyToUpdate === 'dueDate') {
      updates.dueDate = card.due;
    }
    if (propertyToUpdate === 'startDate') {
      updates.startDate = card.start;
    }

    let updatedNode = node;
    for (const [prop, val] of Object.entries(updates)) {
      updatedNode = await tauriInvoke('api:updateNodeProperty', {
        projectName,
        propertyToUpdate: prop,
        nodeId: node.id,
        newValue: val,
        trelloAuth: null,
      });
    }
    return updatedNode;
  } catch (err) {
    console.error('[TrelloSyncService] Failed to sync property to Trello:', err);
    if (!report) throw err;
    reportTrelloSyncFailure({
      action: 'update',
      title: 'Trello update failed',
      summary: `Couldn't update the ${propertyLabel} for "${cardTitle}" on Trello.`,
      successSummary: `Updated the ${propertyLabel} for "${cardTitle}" on Trello.`,
      detail: [
        { label: 'Card', value: cardTitle },
        { label: 'Change', value: propertyLabel },
        { label: 'Value', value: previewSyncValue(propertyToUpdate, newValue) },
        { label: 'Saved in banFlow', value: 'Yes. Trello was not updated.' },
      ],
      error: err,
      retry: () => syncNodePropertyToTrello(
        node,
        propertyToUpdate,
        newValue,
        getTrelloAuth(),
        { report: false },
      ),
    });
    return node;
  }
}

/**
 * Move a linked card to another list when dragging between parents.
 */
export async function syncCardListAfterMove(
  nodeId,
  destinationParent,
  trelloAuth = getTrelloAuth(),
  options = {},
) {
  const report = options.report !== false;

  if (!trelloAuth?.key || !trelloAuth?.token) {
    if (!report) throw new Error('Trello is not connected.');
    return;
  }

  const projectName = getProjectName();
  if (!projectName) {
    if (!report) throw new Error('No project is open.');
    return;
  }

  const nodes = (await tauriInvoke('api:getNodes', { projectName })) || {};
  const node = nodes[nodeId];
  const cardId = trelloCardId(node);
  const listId = trelloListId(destinationParent);
  const cardTitle = node?.title || 'Card';
  const columnTitle = destinationParent?.title || 'the new column';

  if (!node || !cardId || !listId) {
    if (!report) {
      throw new Error(
        !listId
          ? `"${columnTitle}" is not linked to a Trello list.`
          : 'This card is not linked to Trello.',
      );
    }
    return;
  }

  const nodesById = nodes;
  const linkedCards = (destinationParent.nodeIds || [])
    .map((id) => nodesById[id])
    .filter((entry) => trelloCardId(entry));
  const cardIndex = linkedCards.findIndex((entry) => entry.id === nodeId);
  const beforeCard = cardIndex > 0 ? linkedCards[cardIndex - 1] : null;
  const afterCard = cardIndex >= 0 && cardIndex < linkedCards.length - 1
    ? linkedCards[cardIndex + 1]
    : null;
  const neighborsMissingPos = (beforeCard && readTrelloPos(beforeCard) == null)
    || (afterCard && readTrelloPos(afterCard) == null);
  const pos = neighborsMissingPos
    ? null
    : positionBetween(
      beforeCard ? readTrelloPos(beforeCard) : null,
      afterCard ? readTrelloPos(afterCard) : null,
    );

  const params = [`idList=${listId}`];
  if (pos != null) params.push(`pos=${pos}`);
  const url = `${TRELLO_API}/cards/${cardId}?${buildAuthQuery(trelloAuth)}&${params.join('&')}`;

  try {
    if (pos == null) {
      await axios.put(
        `${TRELLO_API}/cards/${cardId}?${buildAuthQuery(trelloAuth)}&idList=${listId}`,
        {},
        { headers: { Accept: 'application/json' } },
      );
      await rebalanceCardPositions(linkedCards, trelloAuth);
    } else {
      const { data: card } = await axios.put(url, {}, { headers: { Accept: 'application/json' } });
      await saveNodeTrello(nodeId, card);
    }
  } catch (err) {
    console.error('[TrelloSyncService] Failed to move Trello card:', err);
    if (!report) throw err;
    reportTrelloSyncFailure({
      action: 'move',
      title: 'Trello move failed',
      summary: `Couldn't move "${cardTitle}" to ${columnTitle} on Trello.`,
      successSummary: `Moved "${cardTitle}" to ${columnTitle} on Trello.`,
      detail: [
        { label: 'Card', value: cardTitle },
        { label: 'Column', value: columnTitle },
        {
          label: 'Saved in banFlow',
          value: 'Yes. The card is in this column here, but Trello still has the old list.',
        },
      ],
      error: err,
      retry: () => syncCardListAfterMove(
        nodeId,
        destinationParent,
        getTrelloAuth(),
        { report: false },
      ),
    });
  }
}

/**
 * Create a Trello card for a new local node when parent column is linked.
 */
export async function createTrelloCardForNode(
  node,
  parent,
  trelloAuth = getTrelloAuth(),
  options = {},
) {
  const report = options.report !== false;
  const cardTitle = node?.title || 'Untitled';
  const columnTitle = parent?.title || 'this column';

  if (!trelloAuth?.key || !trelloAuth?.token || !node || !parent?.trello) {
    if (!report) {
      throw new Error('Trello is not connected, or this column is not linked to a list.');
    }
    return null;
  }

  const listId = trelloListId(parent);
  if (!listId) {
    if (!report) throw new Error(`"${columnTitle}" is not linked to a Trello list.`);
    return null;
  }

  const url = `${TRELLO_API}/cards?idList=${listId}&${buildAuthQuery(trelloAuth)}&name=${encodeURIComponent(cardTitle)}`;

  try {
    const { data: card } = await axios.post(url, {}, {
      headers: { Accept: 'application/json' },
    });
    return card;
  } catch (err) {
    console.error('[TrelloSyncService] Failed to create Trello card:', err);
    if (!report) throw err;
    reportTrelloSyncFailure({
      action: 'create',
      title: 'Trello card was not created',
      summary: `Couldn't create a Trello card for "${cardTitle}".`,
      successSummary: `Created a Trello card for "${cardTitle}".`,
      detail: [
        { label: 'Card', value: cardTitle },
        { label: 'Column', value: columnTitle },
        { label: 'Saved in banFlow', value: 'Yes. No matching Trello card was created.' },
      ],
      error: err,
      retry: async () => {
        const card = await createTrelloCardForNode(
          node,
          parent,
          getTrelloAuth(),
          { report: false },
        );
        if (!card) throw new Error('Trello did not return a card.');
        await applyTrelloCardToLocalNode(node.id, card);
      },
    });
    return null;
  }
}

/**
 * Apply Trello card fields to local node after create/pull (no upstream sync).
 */
export async function applyTrelloCardToLocalNode(nodeId, card) {
  const projectName = getProjectName();
  if (!projectName || !card) return;

  const { description, timeSpent } =
    NodeService.extractBanflowTimeSpentFromDescription(card.desc || '');

  await tauriInvoke('api:updateNodeProperty', {
    projectName,
    propertyToUpdate: 'trello',
    nodeId,
    newValue: card,
    trelloAuth: null,
  });

  if (description) {
    await tauriInvoke('api:updateNodeProperty', {
      projectName,
      propertyToUpdate: 'description',
      nodeId,
      newValue: description,
      trelloAuth: null,
    });
  }
  if (typeof timeSpent === 'number') {
    await tauriInvoke('api:updateNodeProperty', {
      projectName,
      propertyToUpdate: 'timeSpent',
      nodeId,
      newValue: timeSpent,
      trelloAuth: null,
    });
  }
  const { tags, labels } = labelUpdatesFromCard(card);
  if (tags.length > 0) {
    await tauriInvoke('api:updateNodeProperty', {
      projectName,
      propertyToUpdate: 'tags',
      nodeId,
      newValue: tags,
      trelloAuth: null,
    });
  }
  if (labels.length > 0) {
    await tauriInvoke('api:updateNodeProperty', {
      projectName,
      propertyToUpdate: 'labels',
      nodeId,
      newValue: labels,
      trelloAuth: null,
    });
  }
  await syncTrelloLabelsToGlobalTags(card);
  if (card.due !== undefined) {
    await tauriInvoke('api:updateNodeProperty', {
      projectName,
      propertyToUpdate: 'dueDate',
      nodeId,
      newValue: card.due,
      trelloAuth: null,
    });
  }
  if (card.start !== undefined) {
    await tauriInvoke('api:updateNodeProperty', {
      projectName,
      propertyToUpdate: 'startDate',
      nodeId,
      newValue: card.start,
      trelloAuth: null,
    });
  }
}

/**
 * After local node create: create upstream card if parent list is linked.
 */
export async function syncNewNodeToTrello(node, parentId, trelloData) {
  if (trelloData || !node?.id) return node;

  const trelloAuth = getTrelloAuth();
  if (!trelloAuth) return node;

  const parents = await fetchParents();
  const parent = parents[parentId];
  if (!parent?.trello || node.trello) return node;

  const card = await createTrelloCardForNode(node, parent, trelloAuth);
  if (!card) return node;

  await applyTrelloCardToLocalNode(node.id, card);

  const nodes = (await tauriInvoke('api:getNodes', {
    projectName: getProjectName(),
  })) || {};
  return nodes[node.id] || node;
}

async function saveNodeTrello(nodeId, trello) {
  const projectName = getProjectName();
  if (!projectName || !nodeId || !trello) return;
  await tauriInvoke('api:updateNodeProperty', {
    projectName,
    propertyToUpdate: 'trello',
    nodeId,
    newValue: trello,
    trelloAuth: null,
  });
}

async function saveParentTrello(parentId, trello) {
  const projectName = getProjectName();
  if (!projectName || !parentId || !trello) return;
  await tauriInvoke('api:updateParentProperty', {
    projectName,
    propertyToUpdate: 'trello',
    parentId,
    newValue: trello,
  });
}

async function putTrelloPos(kind, id, pos, trelloAuth) {
  const url = `${TRELLO_API}/${kind}/${id}?${buildAuthQuery(trelloAuth)}&pos=${pos}`;
  const { data } = await axios.put(url, {}, { headers: { Accept: 'application/json' } });
  return data;
}

async function rebalanceCardPositions(linkedCards, trelloAuth) {
  for (let index = 0; index < linkedCards.length; index += 1) {
    const card = linkedCards[index];
    const cardId = trelloCardId(card);
    if (!cardId) continue;
    const pos = (index + 1) * 65536;
    const updated = await putTrelloPos('cards', cardId, pos, trelloAuth);
    await saveNodeTrello(card.id, updated);
  }
}

async function rebalanceListPositions(linkedParents, trelloAuth) {
  for (let index = 0; index < linkedParents.length; index += 1) {
    const parent = linkedParents[index];
    const listId = trelloListId(parent);
    if (!listId) continue;
    const pos = (index + 1) * 65536;
    const updated = await putTrelloPos('lists', listId, pos, trelloAuth);
    await saveParentTrello(parent.id, updated);
  }
}

function linkedInOrder(ids, byId, idOf) {
  return (ids || []).map((id) => byId[id]).filter((entry) => idOf(entry));
}

/**
 * After a column drag, set that list's Trello position between its new neighbors.
 */
export async function syncListOrderAfterReorder(
  parentOrder,
  movedParentId,
  trelloAuth = getTrelloAuth(),
  options = {},
) {
  const report = options.report !== false;
  if (!trelloAuth?.key || !trelloAuth?.token || !movedParentId) {
    if (!report) throw new Error('Trello is not connected.');
    return;
  }

  const parents = await fetchParents();
  const moved = parents[movedParentId];
  const listId = trelloListId(moved);
  if (!listId) {
    if (!report) throw new Error('This column is not linked to a Trello list.');
    return;
  }

  const columnTitle = moved.title || 'Column';
  const linked = linkedInOrder(parentOrder, parents, trelloListId);
  const index = linked.findIndex((parent) => parent.id === movedParentId);
  if (index < 0) return;

  const before = index > 0 ? linked[index - 1] : null;
  const after = index < linked.length - 1 ? linked[index + 1] : null;

  try {
    if ((before && readTrelloPos(before) == null) || (after && readTrelloPos(after) == null)) {
      await rebalanceListPositions(linked, trelloAuth);
      return;
    }
    const pos = positionBetween(
      before ? readTrelloPos(before) : null,
      after ? readTrelloPos(after) : null,
    );
    if (pos == null) {
      await rebalanceListPositions(linked, trelloAuth);
      return;
    }
    const updated = await putTrelloPos('lists', listId, pos, trelloAuth);
    await saveParentTrello(movedParentId, updated);
  } catch (err) {
    console.error('[TrelloSyncService] Failed to reorder Trello list:', err);
    if (!report) throw err;
    reportTrelloSyncFailure({
      action: 'reorder-list',
      title: 'Trello column order failed',
      summary: `Couldn't update the order of "${columnTitle}" on Trello.`,
      successSummary: `Updated the order of "${columnTitle}" on Trello.`,
      detail: [
        { label: 'Column', value: columnTitle },
        { label: 'Saved in banFlow', value: 'Yes. Trello still has the previous column order.' },
      ],
      error: err,
      retry: () => syncListOrderAfterReorder(
        parentOrder,
        movedParentId,
        getTrelloAuth(),
        { report: false },
      ),
    });
  }
}

/**
 * After reordering cards inside a column, set that card's Trello position.
 */
export async function syncCardOrderAfterReorder(
  parentId,
  nodeIds,
  movedNodeId,
  trelloAuth = getTrelloAuth(),
  options = {},
) {
  const report = options.report !== false;
  if (!trelloAuth?.key || !trelloAuth?.token || !movedNodeId) {
    if (!report) throw new Error('Trello is not connected.');
    return;
  }

  const projectName = getProjectName();
  if (!projectName) {
    if (!report) throw new Error('No project is open.');
    return;
  }

  const [parents, nodes] = await Promise.all([
    fetchParents(),
    tauriInvoke('api:getNodes', { projectName }),
  ]);
  const parent = parents[parentId];
  const listId = trelloListId(parent);
  const moved = nodes?.[movedNodeId];
  const cardId = trelloCardId(moved);
  if (!listId || !cardId) {
    if (!report) throw new Error('This card is not linked to a Trello list.');
    return;
  }

  const cardTitle = moved.title || 'Card';
  const columnTitle = parent?.title || 'column';
  const linked = linkedInOrder(nodeIds, nodes || {}, trelloCardId);
  const index = linked.findIndex((node) => node.id === movedNodeId);
  if (index < 0) return;

  const before = index > 0 ? linked[index - 1] : null;
  const after = index < linked.length - 1 ? linked[index + 1] : null;

  try {
    if ((before && readTrelloPos(before) == null) || (after && readTrelloPos(after) == null)) {
      await rebalanceCardPositions(linked, trelloAuth);
      return;
    }
    const pos = positionBetween(
      before ? readTrelloPos(before) : null,
      after ? readTrelloPos(after) : null,
    );
    if (pos == null) {
      await rebalanceCardPositions(linked, trelloAuth);
      return;
    }
    const updated = await putTrelloPos('cards', cardId, pos, trelloAuth);
    await saveNodeTrello(movedNodeId, updated);
  } catch (err) {
    console.error('[TrelloSyncService] Failed to reorder Trello card:', err);
    if (!report) throw err;
    reportTrelloSyncFailure({
      action: 'reorder-card',
      title: 'Trello card order failed',
      summary: `Couldn't update the order of "${cardTitle}" in ${columnTitle} on Trello.`,
      successSummary: `Updated the order of "${cardTitle}" on Trello.`,
      detail: [
        { label: 'Card', value: cardTitle },
        { label: 'Column', value: columnTitle },
        { label: 'Saved in banFlow', value: 'Yes. Trello still has the previous card order.' },
      ],
      error: err,
      retry: () => syncCardOrderAfterReorder(
        parentId,
        nodeIds,
        movedNodeId,
        getTrelloAuth(),
        { report: false },
      ),
    });
  }
}

/**
 * Fetch Trello card by id.
 */
export async function fetchTrelloCard(cardId, trelloAuth = getTrelloAuth()) {
  if (!cardId || !trelloAuth?.key || !trelloAuth?.token) return null;
  const url = `${TRELLO_API}/cards/${cardId}?${buildAuthQuery(trelloAuth)}`;
  const { data } = await axios.get(url, {
    headers: { Accept: 'application/json' },
  });
  return data;
}

export default {
  getTrelloAuth,
  syncNodePropertyToTrello,
  syncCardListAfterMove,
  syncListOrderAfterReorder,
  syncCardOrderAfterReorder,
  createTrelloCardForNode,
  applyTrelloCardToLocalNode,
  syncNewNodeToTrello,
  fetchTrelloCard,
};
