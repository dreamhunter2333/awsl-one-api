import { Context } from "hono";

export const getJsonObjectValue = (value: string): unknown => {
    try {
        return JSON.parse(value);
    } catch {
        return null;
    }
};

export const saveSetting = async (
    c: Context<HonoCustomType>,
    key: string, value: string
) => {
    await c.env.DB.prepare(
        `INSERT INTO settings (key, value) VALUES (?, ?)`
        + ` ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
    ).bind(key, value).run();
    return true;
}

const wildcards = new WeakMap<object, Array<{ key: string; regex: RegExp }>>();

export const matchWildcard = (source: object, model: string): string | undefined => {
    let patterns = wildcards.get(source);
    if (!patterns) {
        const keys: string[] = Array.isArray(source) ? source : Object.keys(source);
        patterns = keys.filter(key => key.includes("*")).map(key => {
            const pattern = key.split(/\*+/).map(part => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*");
            return { key, regex: new RegExp(`^${pattern}$`, "i") };
        });
        wildcards.set(source, patterns);
    }
    return patterns.find(({ regex }) => regex.test(model))?.key;
};

export const matchRecord = <T>(
    values: Record<string, T> | undefined, model: string, deployment = model
): T | null => {
    if (!values) return null;
    if (Object.hasOwn(values, model)) return values[model];
    if (deployment !== model && Object.hasOwn(values, deployment)) return values[deployment];
    const key = matchWildcard(values, model) ?? (deployment !== model ? matchWildcard(values, deployment) : undefined);
    return key === undefined ? null : values[key];
};
