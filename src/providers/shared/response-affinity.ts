import type { ProxyRequest } from "../../schemas";
import type { Candidate } from "./channel-resolver";
import { Context } from "hono";

const responseRouteSignature = async (config: ChannelConfig): Promise<string> => {
    const key = JSON.stringify([config.type, config.endpoint, config.api_key, config.api_version ?? ""]);
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
    return Array.from(new Uint8Array(hash), value => value.toString(16).padStart(2, "0")).join("");
};

const loadResponseRoute = (c: Context<HonoCustomType>, tokenId: string, id: string) =>
    c.env.DB.prepare(`SELECT channel_key, route_signature FROM response_route
        WHERE token_id = ? AND response_id = ? AND created_at >= datetime('now', '-30 days')`)
        .bind(tokenId, id).first<{ channel_key: string; route_signature: string }>();

export const rememberResponseRoute = async (
    c: Context<HonoCustomType>, tokenId: string, id: string, channel: string, config: ChannelConfig,
) => {
    if (!id || id.length > 256) return;
    const signature = await responseRouteSignature(config);
    await c.env.DB.prepare(`INSERT INTO response_route (token_id, response_id, channel_key, route_signature, created_at)
        VALUES (?, ?, ?, ?, datetime('now'))
        ON CONFLICT(token_id, response_id) DO UPDATE SET
            channel_key = CASE WHEN response_route.created_at < datetime('now', '-30 days')
                THEN excluded.channel_key ELSE response_route.channel_key END,
            route_signature = CASE WHEN response_route.created_at < datetime('now', '-30 days')
                OR (response_route.channel_key = excluded.channel_key AND response_route.route_signature = excluded.route_signature)
                THEN excluded.route_signature ELSE '' END,
            created_at = CASE WHEN response_route.created_at < datetime('now', '-30 days')
                THEN excluded.created_at ELSE response_route.created_at END
        WHERE response_route.created_at < datetime('now', '-30 days')
           OR (response_route.route_signature <> '' AND
               (response_route.channel_key <> excluded.channel_key OR response_route.route_signature <> excluded.route_signature))`).bind(tokenId, id, channel, signature).run();
};

export const resolveResponseChannel = async (
    c: Context<HonoCustomType>, tokenId: string, body: ProxyRequest, candidates: Candidate[]
) => {
    const invalid = (message: string) => c.json({ error: { type: "invalid_request_error", message } }, 400);
    if (body.background === true || body.conversation != null) {
        return invalid("Background Responses and conversation IDs are not supported");
    }
    const id = body.previous_response_id;
    if (id == null) return candidates;
    if (typeof id !== "string" || !id || id.length > 256) return invalid("Invalid previous_response_id");

    try {
        const route = await loadResponseRoute(c, tokenId, id);
        const candidate = candidates.find(item => item.key === route?.channel_key);
        if (!route || !candidate || await responseRouteSignature(candidate.config) !== route.route_signature) {
            return invalid("Previous response is unavailable for this token and model");
        }
        return [candidate];
    } catch (error) {
        console.error("Responses channel affinity unavailable", error);
        return c.text("Responses channel affinity unavailable", 503);
    }
};
