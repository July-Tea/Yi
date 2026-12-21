export function isObjectRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
