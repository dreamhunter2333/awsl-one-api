import { buildUpstreamRequest, fetchUpstream, forwardWithUsage } from "./shared/transport"
import { Context } from "hono"
import { checkoutImageUsage } from "./shared/image-usage-utils"

export default {
    async fetch(
        c: Context<HonoCustomType>,
        config: ChannelConfig,
        requestBody: any,
        usage: UsageTracker,
    ): Promise<Response> {
        const proxyRequest = buildUpstreamRequest(c.req.raw, requestBody, config)
        const response = await fetchUpstream(proxyRequest, c.req.raw.signal)

        return forwardWithUsage(c, response, usage, observed => checkoutImageUsage(usage, observed))
    }
}
