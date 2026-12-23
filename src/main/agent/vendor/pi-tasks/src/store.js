import { nextItemId } from "./ids.js";
import { createEmptyState, TASK_EVENT_CUSTOM_TYPE, } from "./model.js";
import { reduceTaskState, TaskTransitionError } from "./reducer.js";
export function createTaskRuntimeStore(initialState = createEmptyState()) {
    let state = initialState;
    return {
        getState() {
            return state;
        },
        replay(branchEntries) {
            const replayed = replayBranchEntries(branchEntries);
            state = replayed.state;
            return replayed;
        },
        append(event, appendEntry) {
            const next = reduceTaskState(state, event);
            appendEntry(TASK_EVENT_CUSTOM_TYPE, event);
            state = next;
            return state;
        },
    };
}
export function replayBranchEntries(entries) {
    let state = createEmptyState();
    const malformedEvents = [];
    const renamed = new Map();
    let repaired = false;
    for (const entry of entries) {
        if (entry.type !== "custom" || entry.customType !== TASK_EVENT_CUSTOM_TYPE)
            continue;
        if (!isTaskEvent(entry.data)) {
            malformedEvents.push(`Entry ${entry.id ?? "unknown"} is not a pi-tasks event`);
            continue;
        }
        try {
            // A snapshot already holds the repaired numbers: later entries mean exactly what they say.
            if (entry.data.type === "task.snapshot") {
                state = reduceTaskState(state, entry.data);
                renamed.clear();
                repaired = false;
                continue;
            }
            const event = repairIds(state, entry.data, renamed);
            state = reduceTaskState(state, event);
            const kind = event.type === "task.evidence_added" ? "evidence" : event.type === "task.decision_recorded" ? "decision" : undefined;
            if (kind && event[kind].id !== entry.data[kind].id) {
                repaired = true;
                // A repeated observation was linked to the first record, so the new number was never used.
                if (kind === "evidence" && !state.tasks[event.taskId].evidence.some((item) => item.id === event.evidence.id))
                    renamed.delete(`${event.taskId}/${entry.data.evidence.id}`);
            }
        }
        catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            malformedEvents.push(`Entry ${entry.id ?? entry.data.id}: ${message}`);
        }
    }
    if (malformedEvents.length > 0) {
        state.warnings.push(...malformedEvents);
    }
    return { state, malformedEvents, repaired };
}
/**
 * Yi: older runs restarted numbering after a pause, so a task could hold two E1.
 * Give the later one a free number; what follows in the log refers to the later one.
 */
function repairIds(state, event, renamed) {
    const task = state.tasks[event.taskId];
    if (!task)
        return event;
    const key = (id) => `${event.taskId}/${id}`;
    const current = (id) => renamed.get(key(id)) ?? id;
    const all = (ids) => ids?.some((id) => current(id) !== id) ? ids.map(current) : ids;
    if (event.type === "task.decision_recorded") {
        if (!task.decisions.some((item) => item.id === event.decision.id))
            return event;
        return { ...event, decision: { ...event.decision, id: nextItemId("D", task.decisions) } };
    }
    if (event.type === "task.evidence_added") {
        const { evidence } = event;
        const supersedes = all(evidence.supersedes);
        const taken = task.evidence.some((item) => item.id === evidence.id);
        const id = taken ? nextItemId("E", task.evidence) : evidence.id;
        // The reducer links a repeated observation to the first record instead of adding another.
        if (id !== evidence.id)
            renamed.set(key(evidence.id), id);
        else
            renamed.delete(key(evidence.id));
        return id === evidence.id && supersedes === evidence.supersedes
            ? event
            : { ...event, evidence: { ...evidence, id, ...(supersedes ? { supersedes } : {}) } };
    }
    if (event.type === "task.updated") {
        const stepEvidenceIds = all(event.stepEvidenceIds);
        return stepEvidenceIds === event.stepEvidenceIds ? event : { ...event, stepEvidenceIds };
    }
    if (event.type === "task.completed") {
        const evidenceIds = all(event.evidenceIds);
        const criterionResults = event.criterionResults?.map((item) => ({ ...item, ...(item.evidenceIds ? { evidenceIds: all(item.evidenceIds) } : {}) }));
        return { ...event, evidenceIds, ...(criterionResults ? { criterionResults } : {}) };
    }
    return event;
}
export function snapshotState(state) {
    const { events: _events, ...snapshot } = state;
    return snapshot;
}
function isTaskEvent(value) {
    if (!value || typeof value !== "object")
        return false;
    const maybe = value;
    return ((maybe.version === 1 || maybe.version === 2) &&
        typeof maybe.id === "string" &&
        typeof maybe.type === "string");
}
export function errorText(error) {
    if (error instanceof TaskTransitionError)
        return error.message;
    if (error instanceof Error)
        return error.message;
    return String(error);
}
