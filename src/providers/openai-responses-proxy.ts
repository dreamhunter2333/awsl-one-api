import { buildUpstreamRequest, fetchUpstream, isEventStream, forwardWithUsage } from "./shared/transport"
import { Context } from "hono"
import {
    handleStreamResponse,
    checkoutResponsesUsageData,
} from "./shared/responses-stream-utils"

export default {
    async fetch(
        c: Context<HonoCustomType>,
        config: ChannelConfig,
        requestBody: any,
        usage: UsageTracker,
        onResponseId?: (id: string) => Promise<void>,
    ): Promise<Response> {
        const proxyRequest = buildUpstreamRequest(c.req.raw, requestBody, config)
        const response = await fetchUpstream(proxyRequest, c.req.raw.signal)

        let recordedId: string | undefined;
        const remember = onResponseId && (async (id: string) => {
            if (id === recordedId) return;
            try {
                await onResponseId(id).catch(() => onResponseId(id));
                recordedId = id;
            } catch (error) {
                console.error("Unable to retain Responses channel affinity", error);
            }
        });

        const streaming = isEventStream(response);
        return forwardWithUsage(c, response, usage, (observed, chunkObserved) => streaming
            ? handleStreamResponse(observed.body ?? undefined, requestBody, usage, remember, chunkObserved)
            : checkoutResponsesUsageData(usage, observed, requestBody, remember),
        remember ? (streaming ? "chunk" : "eof") : undefined);
    }
}
