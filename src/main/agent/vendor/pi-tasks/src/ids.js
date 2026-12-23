import { randomUUID } from "node:crypto";
/** Yi: numbers continue from what the task already holds, so a resumed run cannot reuse one. */
export function nextItemId(prefix, items = []) {
    const max = items.reduce((highest, { id }) => {
        const number = id.startsWith(prefix) ? Number(id.slice(prefix.length)) : NaN;
        return Number.isSafeInteger(number) ? Math.max(highest, number) : highest;
    }, 0);
    return `${prefix}${max + 1}`;
}
export function createEventId(taskId, createdAt, type) {
    const safeType = type.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "");
    return `${taskId}-${safeType}-${createdAt}-${randomUUID()}`;
}
