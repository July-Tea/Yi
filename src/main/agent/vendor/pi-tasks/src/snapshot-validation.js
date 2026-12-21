import { isObjectRecord } from "./type-guards.js";
const TASK_STATUSES = {
    pending: true,
    active: true,
    blocked: true,
    review: true,
    done: true,
    cancelled: true,
};
const TASK_PRIORITIES = {
    low: true,
    normal: true,
    high: true,
    urgent: true,
};
const STEP_STATUSES = {
    pending: true,
    active: true,
    done: true,
    skipped: true,
};
const DECOMPOSITION_STATUSES = {
    needs_breakdown: true,
    breaking_down: true,
    atomic: true,
    deferred: true,
};
const CRITERION_STATUSES = {
    pending: true,
    satisfied: true,
    failed: true,
    skipped: true,
};
const EVIDENCE_TYPES = {
    test: true,
    command: true,
    review: true,
    file: true,
    commit: true,
    dogfood: true,
    user_acceptance: true,
    external: true,
    note: true,
};
const VERIFICATION_LEVELS = {
    not_verified: true,
    static_read: true,
    unit_test: true,
    integration_test: true,
    e2e_smoke: true,
    release_grade_e2e: true,
    pi_dogfood: true,
    external_unverified: true,
};
const VERIFIERS = {
    agent: true,
    tool: true,
    user: true,
    external: true,
};
const DECIDERS = { user: true, agent: true };
const BLOCKER_SOURCES = {
    user: true,
    external: true,
    environment: true,
    dependency: true,
    ambiguity: true,
};
export function snapshotStateIssue(value) {
    if (!isObjectRecord(value))
        return "state must be an object";
    if (!isObjectRecord(value.tasks))
        return "state.tasks must be an object";
    if (!isStringArray(value.warnings))
        return "state.warnings must be a string array";
    if (value.events !== undefined)
        return "state.events must be omitted";
    if (value.lastUpdatedAt !== undefined &&
        !isIsoTimestamp(value.lastUpdatedAt)) {
        return "state.lastUpdatedAt must be an ISO timestamp";
    }
    if (value.activeTaskId !== undefined &&
        !isNonEmptyString(value.activeTaskId)) {
        return "state.activeTaskId must be a non-empty string";
    }
    for (const [taskId, task] of Object.entries(value.tasks)) {
        const issue = taskIssue(task, taskId);
        if (issue)
            return issue;
    }
    if (typeof value.activeTaskId === "string" &&
        !Object.hasOwn(value.tasks, value.activeTaskId)) {
        return `state.activeTaskId references missing task ${value.activeTaskId}`;
    }
    return undefined;
}
function taskIssue(value, taskId) {
    const label = `task ${taskId}`;
    if (!isObjectRecord(value))
        return `${label} must be an object`;
    if (value.id !== taskId)
        return `${label}.id must match its state key`;
    for (const field of [
        "title",
        "objective",
        "createdAt",
        "updatedAt",
    ]) {
        if (!isNonEmptyString(value[field]))
            return `${label}.${field} is required`;
    }
    if (!hasAllowedValue(TASK_STATUSES, value.status)) {
        return `${label}.status is invalid`;
    }
    if (!hasAllowedValue(TASK_PRIORITIES, value.priority)) {
        return `${label}.priority is invalid`;
    }
    if (!isBoundedNumber(value.progress, 0, 100)) {
        return `${label}.progress must be between 0 and 100`;
    }
    if (value.confidence !== undefined &&
        !isBoundedNumber(value.confidence, 0, 100)) {
        return `${label}.confidence must be between 0 and 100`;
    }
    for (const field of [
        "dependencies",
        "tags",
        "linkedFiles",
        "linkedCommits",
        "warnings",
    ]) {
        if (!isStringArray(value[field]))
            return `${label}.${field} must be a string array`;
    }
    for (const field of [
        "currentStep",
        "nextAction",
        "parentId",
        "completedAt",
        "cancelledAt",
        "completionSummary",
    ]) {
        if (value[field] !== undefined && typeof value[field] !== "string") {
            return `${label}.${field} must be a string`;
        }
    }
    for (const field of [
        "planSteps",
        "acceptanceCriteria",
        "evidence",
        "decisions",
        "blockers",
    ]) {
        if (!Array.isArray(value[field]))
            return `${label}.${field} must be an array`;
    }
    const criteria = value.acceptanceCriteria;
    const evidence = value.evidence;
    const steps = value.planSteps;
    const criterionIds = new Set();
    const evidenceIds = new Set();
    const stepIds = new Set();
    for (const item of criteria) {
        const issue = criterionIssue(item, label);
        if (issue)
            return issue;
        const id = item.id;
        if (criterionIds.has(id))
            return `${label} has duplicate criterion ${id}`;
        criterionIds.add(id);
    }
    for (const item of evidence) {
        const issue = evidenceIssue(item, taskId, label);
        if (issue)
            return issue;
        const id = item.id;
        if (evidenceIds.has(id))
            return `${label} has duplicate evidence ${id}`;
        evidenceIds.add(id);
    }
    for (const item of steps) {
        const issue = stepIssue(item, taskId, label);
        if (issue)
            return issue;
        const id = item.id;
        if (stepIds.has(id))
            return `${label} has duplicate step ${id}`;
        stepIds.add(id);
    }
    for (const item of value.decisions) {
        const issue = decisionIssue(item, taskId, label);
        if (issue)
            return issue;
    }
    for (const item of value.blockers) {
        const issue = blockerIssue(item, taskId, label);
        if (issue)
            return issue;
    }
    for (const item of criteria) {
        const criterion = item;
        for (const evidenceId of criterion.evidenceIds) {
            if (!evidenceIds.has(evidenceId)) {
                return `${label} criterion ${criterion.id} references missing evidence ${evidenceId}`;
            }
        }
    }
    for (const item of evidence) {
        const evidenceItem = item;
        for (const supersededId of evidenceItem.supersedes ?? []) {
            if (!evidenceIds.has(supersededId)) {
                return `${label} evidence ${evidenceItem.id} supersedes missing evidence ${supersededId}`;
            }
        }
    }
    for (const item of steps) {
        const step = item;
        for (const criterionId of step.criterionIds) {
            if (!criterionIds.has(criterionId)) {
                return `${label} step ${step.id} references missing criterion ${criterionId}`;
            }
        }
        for (const evidenceId of step.evidenceIds) {
            if (!evidenceIds.has(evidenceId)) {
                return `${label} step ${step.id} references missing evidence ${evidenceId}`;
            }
        }
        for (const childId of step.childStepIds) {
            if (!stepIds.has(childId)) {
                return `${label} step ${step.id} references missing child ${childId}`;
            }
        }
    }
    return undefined;
}
function criterionIssue(value, taskLabel) {
    if (!isObjectRecord(value))
        return `${taskLabel} criterion must be an object`;
    if (!isNonEmptyString(value.id))
        return `${taskLabel} criterion.id is required`;
    if (!isNonEmptyString(value.text))
        return `${taskLabel} criterion ${value.id}.text is required`;
    if (!hasAllowedValue(CRITERION_STATUSES, value.status)) {
        return `${taskLabel} criterion ${value.id}.status is invalid`;
    }
    if (!isStringArray(value.evidenceIds)) {
        return `${taskLabel} criterion ${value.id}.evidenceIds must be a string array`;
    }
    if (value.note !== undefined && typeof value.note !== "string") {
        return `${taskLabel} criterion ${value.id}.note must be a string`;
    }
    return undefined;
}
function evidenceIssue(value, taskId, taskLabel) {
    if (!isObjectRecord(value))
        return `${taskLabel} evidence must be an object`;
    if (!isNonEmptyString(value.id))
        return `${taskLabel} evidence.id is required`;
    if (value.taskId !== taskId)
        return `${taskLabel} evidence ${value.id}.taskId is invalid`;
    if (!hasAllowedValue(EVIDENCE_TYPES, value.type)) {
        return `${taskLabel} evidence ${value.id}.type is invalid`;
    }
    if (!hasAllowedValue(VERIFICATION_LEVELS, value.level)) {
        return `${taskLabel} evidence ${value.id}.level is invalid`;
    }
    if (!isNonEmptyString(value.summary)) {
        return `${taskLabel} evidence ${value.id}.summary is required`;
    }
    if (value.passed !== true &&
        value.passed !== false &&
        value.passed !== "unknown") {
        return `${taskLabel} evidence ${value.id}.passed is invalid`;
    }
    if (!isStringArray(value.references)) {
        return `${taskLabel} evidence ${value.id}.references must be a string array`;
    }
    if (!isIsoTimestamp(value.createdAt)) {
        return `${taskLabel} evidence ${value.id}.createdAt must be an ISO timestamp`;
    }
    if (value.supersedes !== undefined && !isStringArray(value.supersedes)) {
        return `${taskLabel} evidence ${value.id}.supersedes must be a string array`;
    }
    if (value.semanticAssessment !== undefined &&
        !isObjectRecord(value.semanticAssessment)) {
        return `${taskLabel} evidence ${value.id}.semanticAssessment must be an object`;
    }
    return qualityIssue(value.quality, `${taskLabel} evidence ${value.id}.quality`);
}
function qualityIssue(value, label) {
    if (!isObjectRecord(value))
        return `${label} must be an object`;
    if (!isNonEmptyString(value.source))
        return `${label}.source is required`;
    if (typeof value.reproducible !== "boolean") {
        return `${label}.reproducible must be a boolean`;
    }
    if (!hasAllowedValue(VERIFIERS, value.verifier)) {
        return `${label}.verifier is invalid`;
    }
    if (!isStringArray(value.artifactRefs)) {
        return `${label}.artifactRefs must be a string array`;
    }
    for (const field of ["command", "observedOutput"]) {
        if (value[field] !== undefined && typeof value[field] !== "string") {
            return `${label}.${field} must be a string`;
        }
    }
    return undefined;
}
function stepIssue(value, taskId, taskLabel) {
    if (!isObjectRecord(value))
        return `${taskLabel} step must be an object`;
    if (!isNonEmptyString(value.id))
        return `${taskLabel} step.id is required`;
    if (value.taskId !== taskId)
        return `${taskLabel} step ${value.id}.taskId is invalid`;
    for (const field of ["text", "expectedOutput"]) {
        if (!isNonEmptyString(value[field])) {
            return `${taskLabel} step ${value.id}.${field} is required`;
        }
    }
    if (!hasAllowedValue(STEP_STATUSES, value.status)) {
        return `${taskLabel} step ${value.id}.status is invalid`;
    }
    if (!hasAllowedValue(DECOMPOSITION_STATUSES, value.decompositionStatus)) {
        return `${taskLabel} step ${value.id}.decompositionStatus is invalid`;
    }
    if (!Number.isInteger(value.depth) || value.depth < 0) {
        return `${taskLabel} step ${value.id}.depth must be a non-negative integer`;
    }
    for (const field of [
        "childStepIds",
        "evidenceIds",
        "criterionIds",
        "allowedActions",
    ]) {
        if (!isStringArray(value[field])) {
            return `${taskLabel} step ${value.id}.${field} must be a string array`;
        }
    }
    if (typeof value.evidenceRequired !== "boolean") {
        return `${taskLabel} step ${value.id}.evidenceRequired must be a boolean`;
    }
    for (const field of [
        "parentStepId",
        "note",
        "startedAt",
        "completedAt",
    ]) {
        if (value[field] !== undefined && typeof value[field] !== "string") {
            return `${taskLabel} step ${value.id}.${field} must be a string`;
        }
    }
    if (value.semanticAssessment !== undefined &&
        !isObjectRecord(value.semanticAssessment)) {
        return `${taskLabel} step ${value.id}.semanticAssessment must be an object`;
    }
    const granularityIssue = granularityCheckIssue(value.granularityCheck, `${taskLabel} step ${value.id}.granularityCheck`);
    if (granularityIssue)
        return granularityIssue;
    return planQualityIssue(value.planQuality, `${taskLabel} step ${value.id}.planQuality`);
}
function granularityCheckIssue(value, label) {
    if (!isObjectRecord(value))
        return `${label} must be an object`;
    if (!isNonEmptyString(value.reason))
        return `${label}.reason is required`;
    for (const field of [
        "isAtomic",
        "canBeDoneInOneAgentAction",
        "hasSingleObservableOutput",
        "hasSingleVerificationMethod",
        "hasNoHiddenSubtasks",
    ]) {
        if (typeof value[field] !== "boolean")
            return `${label}.${field} must be a boolean`;
    }
    return undefined;
}
function planQualityIssue(value, label) {
    if (!isObjectRecord(value))
        return `${label} must be an object`;
    if (!isBoundedNumber(value.score, 0, 100)) {
        return `${label}.score must be between 0 and 100`;
    }
    if (!isStringArray(value.issues))
        return `${label}.issues must be a string array`;
    return undefined;
}
function decisionIssue(value, taskId, taskLabel) {
    if (!isObjectRecord(value))
        return `${taskLabel} decision must be an object`;
    if (!isNonEmptyString(value.id))
        return `${taskLabel} decision.id is required`;
    if (value.taskId !== taskId)
        return `${taskLabel} decision ${value.id}.taskId is invalid`;
    for (const field of ["question", "decision"]) {
        if (!isNonEmptyString(value[field])) {
            return `${taskLabel} decision ${value.id}.${field} is required`;
        }
    }
    if (!hasAllowedValue(DECIDERS, value.decidedBy)) {
        return `${taskLabel} decision ${value.id}.decidedBy is invalid`;
    }
    if (!isIsoTimestamp(value.createdAt)) {
        return `${taskLabel} decision ${value.id}.createdAt must be an ISO timestamp`;
    }
    for (const field of ["rationale", "impact"]) {
        if (value[field] !== undefined && typeof value[field] !== "string") {
            return `${taskLabel} decision ${value.id}.${field} must be a string`;
        }
    }
    return undefined;
}
function blockerIssue(value, taskId, taskLabel) {
    if (!isObjectRecord(value))
        return `${taskLabel} blocker must be an object`;
    if (!isNonEmptyString(value.id))
        return `${taskLabel} blocker.id is required`;
    if (value.taskId !== taskId)
        return `${taskLabel} blocker ${value.id}.taskId is invalid`;
    for (const field of ["reason", "neededToUnblock"]) {
        if (!isNonEmptyString(value[field])) {
            return `${taskLabel} blocker ${value.id}.${field} is required`;
        }
    }
    if (!hasAllowedValue(BLOCKER_SOURCES, value.blockedBy)) {
        return `${taskLabel} blocker ${value.id}.blockedBy is invalid`;
    }
    if (!isIsoTimestamp(value.since)) {
        return `${taskLabel} blocker ${value.id}.since must be an ISO timestamp`;
    }
    if (value.resolvedAt !== undefined && !isIsoTimestamp(value.resolvedAt)) {
        return `${taskLabel} blocker ${value.id}.resolvedAt must be an ISO timestamp`;
    }
    return undefined;
}
function hasAllowedValue(values, value) {
    return typeof value === "string" && values[value] === true;
}
function isNonEmptyString(value) {
    return typeof value === "string" && value.trim().length > 0;
}
function isStringArray(value) {
    return (Array.isArray(value) && value.every((item) => typeof item === "string"));
}
function isBoundedNumber(value, minimum, maximum) {
    return (typeof value === "number" &&
        Number.isFinite(value) &&
        value >= minimum &&
        value <= maximum);
}
function isIsoTimestamp(value) {
    if (typeof value !== "string")
        return false;
    const timestamp = Date.parse(value);
    return (Number.isFinite(timestamp) && new Date(timestamp).toISOString() === value);
}
