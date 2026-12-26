import { Context } from "hono";

const upstreamHeaders = (request: Request): Headers => {
    const headers = new Headers({ "Content-Type": "application/json" });
    for (const name of ["accept", "anthropic-version", "anthropic-beta", "openai-beta"]) {
        const value = request.headers.get(name);
        if (value) headers.set(name, value);
    }
    return headers;
};

const upstreamUrl = (endpoint: string, pathname: string): URL => {
    const url = new URL(endpoint);
    if (endpoint.endsWith("#")) {
        url.hash = "";
        return url;
    }
    const basePath = url.pathname.replace(/\/$/, "");
    url.pathname = basePath.endsWith("/v1")
        ? basePath + pathname.replace(/^\/v1/, "")
        : basePath + pathname;
    return url;
};

export const buildUpstreamRequest = (
    request: Request, body: Record<string, any>, config: ChannelConfig
): Request => {
    const pathname = new URL(request.url).pathname;
    const headers = upstreamHeaders(request);
    if (body.stream && pathname === "/v1/chat/completions") {
        body.stream_options = { ...body.stream_options, include_usage: true };
    }
    const azure = config.type.startsWith("azure-");
    if (!azure) {
        const claude = config.type === "claude";
        headers.set(claude ? "x-api-key" : "Authorization", claude ? config.api_key : `Bearer ${config.api_key}`);
        if (claude) headers.set("anthropic-version", config.api_version || headers.get("anthropic-version") || "2023-06-01");
        return new Request(upstreamUrl(config.endpoint, pathname), {
            method: request.method, headers, body: JSON.stringify(body),
        });
    }

    const url = new URL(config.endpoint);
    const basePath = url.pathname.replace(/\/$/, "");
    const exact = config.endpoint.endsWith("#");
    const responses = config.type === "azure-openai-responses";
    const v1 = responses || basePath.endsWith("/openai/v1");
    if (!exact) {
        const operation = pathname.replace(/^\/v1\//, "");
        const base = basePath.replace(responses ? /\/openai(?:\/v1)?(?:\/responses)?$/ : /\/openai(?:\/v1)?$/, "");
        url.pathname = v1
            ? `${base}/openai/v1/${operation}`
            : `${base}/openai/deployments/${encodeURIComponent(body.model)}/${operation}`;
    }
    url.hash = "";
    if (config.api_version) url.searchParams.set("api-version", config.api_version);
    headers.set("api-key", config.api_key);
    if (!exact && !v1 && config.type === "azure-openai-image") delete body.model;
    return new Request(url, {
        method: request.method, headers, body: JSON.stringify(body),
    });
};

export const fetchUpstream = async (request: Request, clientSignal: AbortSignal): Promise<Response> => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(new Error("Upstream response timeout")), 60_000);
    try {
        const response = await fetch(request, {
            signal: AbortSignal.any([clientSignal, controller.signal, AbortSignal.timeout(10 * 60_000)]),
            redirect: "manual",
        });
        if (response.status >= 300 && response.status < 400) {
            await response.body?.cancel();
            throw new Error("Upstream redirects are not allowed");
        }
        return response;
    } finally {
        clearTimeout(timeout);
    }
};

export const mediaType = (response: Response): string =>
    response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() ?? "";

export const isEventStream = (response: Response): boolean => mediaType(response) === "text/event-stream";

export const isRetryableStatus = (status: number): boolean => {
    return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
};

const finishUsage = async (task: Promise<void>, tracker: UsageTracker, forwarded: Promise<void> = Promise.resolve()): Promise<void> => {
    try {
        await task;
    } catch (error) {
        tracker.fail();
        console.error("Unable to read upstream usage", error);
    } finally {
        await forwarded;
        await tracker.complete();
    }
};

export const drainResponse = async (response: Response): Promise<void> => {
    const reader = response.body?.getReader();
    if (!reader) return;
    try {
        while (!(await reader.read()).done) {}
    } finally {
        reader.releaseLock();
    }
};

export const forwardWithUsage = (
    c: Context<HonoCustomType>, response: Response, tracker: UsageTracker,
    readUsage: (response: Response, chunkObserved?: () => void) => Promise<void>,
    observationBarrier?: "chunk" | "eof",
): Response => {
    if (!response.ok) return response;
    if (!response.body) {
        c.executionCtx.waitUntil(finishUsage(readUsage(response), tracker));
        return response;
    }
    const reader = response.body.getReader();
    const observed = new TransformStream<Uint8Array, Uint8Array>();
    const writer = observed.writable.getWriter();
    let observing = true;
    let acknowledgeChunk: (() => void) | undefined;
    let finishForwarding!: () => void;
    const forwarded = new Promise<void>(resolve => { finishForwarding = resolve; });
    const init = { status: response.status, statusText: response.statusText, headers: response.headers };
    const observation = readUsage(new Response(observed.readable, init),
        observationBarrier === "chunk" ? () => acknowledgeChunk?.() : undefined);
    if (observationBarrier === "chunk") {
        const stopObserving = () => {
            observing = false;
            acknowledgeChunk?.();
        };
        void observation.then(stopObserving, stopObserving);
    }
    c.executionCtx.waitUntil(finishUsage(observation, tracker, forwarded));
    const clientBody = new ReadableStream<Uint8Array>({
        async pull(controller) {
            try {
                const { done, value } = await reader.read();
                if (observing) {
                    try {
                        if (done) await writer.close();
                        else if (observationBarrier === "chunk") {
                            const acknowledged = new Promise<void>(resolve => { acknowledgeChunk = resolve; });
                            await writer.write(value);
                            await acknowledged;
                            acknowledgeChunk = undefined;
                        } else await writer.write(value);
                    } catch {
                        observing = false;
                    }
                }
                if (done) {
                    if (observationBarrier) await observation.catch(() => {});
                    controller.close();
                    finishForwarding();
                }
                else controller.enqueue(value);
            } catch (error) {
                tracker.fail();
                await writer.abort(error).catch(() => {});
                controller.error(error);
                finishForwarding();
            }
        },
        async cancel(reason) {
            tracker.fail();
            try {
                await Promise.all([
                    reader.cancel(reason),
                    writer.abort(reason ?? new Error("Client cancelled response")).catch(() => {}),
                ]);
            } finally {
                finishForwarding();
            }
        },
    }, { highWaterMark: 0 });
    return new Response(clientBody, init);
};
