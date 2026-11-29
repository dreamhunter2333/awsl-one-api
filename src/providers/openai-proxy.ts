import { buildUpstreamRequest, fetchUpstream, isEventStream, forwardWithUsage } from "./shared/transport"
import { Context } from "hono"
import { checkoutUsageData, handleStreamResponse } from "./shared/openai-stream-utils"

export default {
    async fetch(
        c: Context<HonoCustomType>,
        config: ChannelConfig,
        requestBody: any,
        usage: UsageTracker,
    ): Promise<Response> {
        const { stream } = requestBody;

        if (stream) {
            requestBody.stream_options = {
                ...(requestBody.stream_options || {}),
                include_usage: true,
            }
        }

        const proxyRequest = buildUpstreamRequest(c.req.raw, requestBody, config)
        const response = await fetchUpstream(proxyRequest, c.req.raw.signal)

        return forwardWithUsage(c, response, usage, observed => {
            if (isEventStream(observed)) {
                return handleStreamResponse(observed.body ?? undefined, usage)
            }
            return checkoutUsageData(usage, observed)
        })
    }
}
