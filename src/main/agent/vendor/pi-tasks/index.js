import { registerTaskCommands } from "./src/commands.js";
import { createEventId } from "./src/ids.js";
import { buildTaskResume } from "./src/render.js";
import { createSemanticCapabilityMonitor } from "./src/semantic-capability.js";
import { TASK_STATE_EVENT, TASK_WIDGET_ID, } from "./src/state-events.js";
import { createTaskRuntimeStore, snapshotState } from "./src/store.js";
import { reconcileTaskTools, registerTaskTools } from "./src/tools.js";
import { updateTaskUi } from "./src/widget.js";
export { TASK_STATE_EVENT, TASK_WIDGET_ID, };
export default function (pi) {
    const store = createTaskRuntimeStore();
    const semanticMonitor = createSemanticCapabilityMonitor();
    const saveSnapshot = (ctx, reason) => {
        const state = store.getState();
        if (Object.keys(state.tasks).length === 0)
            return;
        const createdAt = new Date().toISOString();
        const event = {
            version: 2,
            id: createEventId(state.activeTaskId ?? "snapshot", createdAt, "task.snapshot"),
            type: "task.snapshot",
            taskId: state.activeTaskId ?? "snapshot",
            createdAt,
            source: "system",
            state: snapshotState(state),
            resume: buildTaskResume(state),
            reason,
        };
        const next = store.append(event, (customType, data) => {
            pi.appendEntry(customType, data);
        });
        updateTaskUi(pi, ctx, next, "task_mutation");
    };
    const replay = async (ctx, reason) => {
        const result = store.replay(ctx.sessionManager.getBranch());
        // Yi: write the repaired numbers down, so entries added from here on refer to them.
        if (result.repaired)
            saveSnapshot(ctx, "resume_repair");
        await reconcileTaskTools(pi, result.state);
        updateTaskUi(pi, ctx, result.state, reason);
        if (result.malformedEvents.length > 0) {
            ctx.ui.notify(`pi-tasks skipped ${result.malformedEvents.length} malformed event(s)`, "warning");
        }
        await semanticMonitor.refresh(ctx);
    };
    pi.on("session_start", async (_event, ctx) => replay(ctx, "session_start"));
    pi.on("session_switch", async (_event, ctx) => replay(ctx, "session_switch"));
    pi.on("session_tree", async (_event, ctx) => replay(ctx, "session_tree"));
    pi.on("session_before_compact", async (_event, ctx) => saveSnapshot(ctx, "compaction"));
    registerTaskTools(pi, store);
    registerTaskCommands(pi, store, semanticMonitor);
}
