const MAX_FIELD_SIZE = 256 * 1024;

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

    constructor(private readonly fields: readonly string[]) {}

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
                this.capture = this.fields.includes(this.key);
            } else if (this.state === "value") {
                if (!this.nested.length && (char === "," || char === "}")) {
                    if (this.capture) {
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
        if (this.field.length + text.length > MAX_FIELD_SIZE) {
            if (this.state === "key") this.invalid = true;
            this.capture = false;
            this.field = "";
            return;
        }
        this.field += text;
    }
}

export const readObservedJson = async <T>(response: Response, fields?: readonly string[]): Promise<T> => {
    const reader = response.body?.getReader();
    if (!reader) throw new Error("Missing upstream JSON body");
    const decoder = new TextDecoder();
    const projection = fields ? new JsonFields(fields) : undefined;
    let text = "";
    try {
        while (true) {
            const chunk = await reader.read();
            const decoded = chunk.done ? decoder.decode() : decoder.decode(chunk.value, { stream: true });
            if (projection) {
                projection.write(decoded);
            } else {
                if (text.length + decoded.length > 8 * 1024 * 1024) throw new Error("Upstream JSON observation limit exceeded");
                text += decoded;
            }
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
