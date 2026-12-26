const MAX_FIELD_SIZE = 256 * 1024;
export type JsonField = string | { name: string; fields: readonly string[] };

export class JsonFields {
    private state: "start" | "key" | "colon" | "value" | "end" = "start";
    private key = "";
    private hasProperty = false;
    private field = "";
    private capture = false;
    private inString = false;
    private escaped = false;
    private nested: string[] = [];
    private result: Record<string, unknown> = Object.create(null);
    private invalid = false;

    private child?: JsonFields;

    constructor(private readonly fields: readonly JsonField[]) {}

    write(chunk: string) {
        if (this.invalid) return;
        const stringSpecial = /["\\]/g;
        for (let i = 0; i < chunk.length; i++) {
            const char = chunk[i];
            if (this.inString) {
                if (this.escaped) {
                    this.escaped = false;
                } else if (char === "\\") {
                    this.escaped = true;
                } else if (char === '"') {
                    this.inString = false;
                    this.append(char);
                    if (this.state === "key") {
                        try {
                            this.key = JSON.parse(this.field);
                        } catch {
                            this.invalid = true;
                            return;
                        }
                        this.state = "colon";
                    }
                    continue;
                } else {
                    stringSpecial.lastIndex = i;
                    const end = stringSpecial.exec(chunk)?.index ?? chunk.length;
                    this.append(chunk.slice(i, end));
                    i = end - 1;
                    continue;
                }
                this.append(char);
                continue;
            }

            if (this.state !== "value" && /\s/.test(char)) continue;
            if (this.state === "start" && char === "{") {
                this.state = "key";
            } else if (this.state === "key" && char === '"') {
                this.hasProperty = true;
                this.field = '"';
                this.capture = true;
                this.inString = true;
            } else if (this.state === "key" && char === "}" && !this.hasProperty) {
                this.state = "end";
            } else if (this.state === "colon" && char === ":") {
                this.state = "value";
                this.field = "";
                const selected = this.fields.find(field => (typeof field === "string" ? field : field.name) === this.key);
                this.capture = selected !== undefined;
                if (typeof selected === "object") this.child = new JsonFields(selected.fields);
            } else if (this.state === "value") {
                if (!this.nested.length && (char === "," || char === "}")) {
                    if (this.child) {
                        this.result[this.key] = this.child.finish();
                        this.child = undefined;
                    } else if (this.capture) {
                        try {
                            this.result[this.key] = JSON.parse(this.field);
                        } catch {
                            this.invalid = true;
                            return;
                        }
                    }
                    this.state = char === "}" ? "end" : "key";
                    continue;
                }
                if (char === '"') this.inString = true;
                if (char === "{" || char === "[") this.nested.push(char === "{" ? "}" : "]");
                if ((char === "}" || char === "]") && this.nested.pop() !== char || this.nested.length > 256) {
                    this.invalid = true;
                    return;
                }
                this.append(char);
            } else {
                this.invalid = true;
                return;
            }
        }
    }

    finish(): Record<string, unknown> | null {
        return !this.invalid && this.state === "end" ? this.result : null;
    }

    private append(text: string) {
        if (!this.capture) return;
        if (this.child) return this.child.write(text);
        if (this.field.length + text.length > MAX_FIELD_SIZE) {
            if (this.state === "key") this.invalid = true;
            this.capture = false;
            this.field = "";
            return;
        }
        this.field += text;
    }
}

export const readObservedJson = async <T>(response: Response, fields: readonly string[], keepBody = false): Promise<T> => {
    const reader = response.body?.getReader();
    if (!reader) throw new Error("Missing upstream JSON body");
    const decoder = new TextDecoder();
    let projection = keepBody ? undefined : new JsonFields(fields);
    let text = "";
    try {
        while (true) {
            const chunk = await reader.read();
            const decoded = chunk.done ? decoder.decode() : decoder.decode(chunk.value, { stream: true });
            if (!projection && text.length + decoded.length > 8 * 1024 * 1024) {
                projection = new JsonFields(fields);
                projection.write(text);
                text = "";
            }
            if (projection) projection.write(decoded);
            else text += decoded;
            if (chunk.done) break;
        }
        if (!projection) return JSON.parse(text);
        const result = projection.finish();
        if (!result) throw new Error("Invalid upstream JSON");
        return result as T;
    } catch (error) {
        void reader.cancel().catch(() => {});
        throw error;
    } finally {
        reader.releaseLock();
    }
};
