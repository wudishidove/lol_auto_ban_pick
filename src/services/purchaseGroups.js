// Live Client supplies inventory snapshots, not shop visits. Infer a short
// purchase window from the first item, but always respect manual boundaries.
export function purchaseGroups(steps) {
  const groups = [];
  steps.forEach((step, index) => {
    const previous = groups[groups.length - 1];
    const near = previous && Number.isFinite(step.time) && Number.isFinite(previous.time)
      && step.time >= previous.time && step.time - previous.time <= 15;
    if (previous && (step.sameVisit ?? near)) {
      previous.entries.push(step);
    } else {
      groups.push({start: index, time: step.time, entries: [step]});
    }
  });
  return groups;
}

export function removePurchase(rows, index) {
  const next = rows.slice();
  const [removed] = next.splice(index, 1);
  if (!removed.sameVisit && next[index]?.sameVisit) {
    next[index] = {...next[index], sameVisit: false, time: removed.time};
  }
  return next;
}

export function swapItems(rows, a, b) {
  const result = rows.slice();
  // Keep each slot's time and group, move only the item and its quantity.
  result[a] = {...rows[a], id: rows[b].id, count: rows[b].count};
  result[b] = {...rows[b], id: rows[a].id, count: rows[a].count};
  return result;
}
