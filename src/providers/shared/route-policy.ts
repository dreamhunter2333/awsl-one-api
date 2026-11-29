export type RouteId = "chat-completions" | "messages" | "responses" | "audio-speech" | "image-generations" | "embeddings"

type RoutePolicy = {
    allowedTypes: ChannelType[]
}

const ROUTE_POLICIES: Record<RouteId, RoutePolicy> = {
    "chat-completions": { allowedTypes: ["openai", "azure-openai"] },
    "messages":         { allowedTypes: ["claude"] },
    "responses":        { allowedTypes: ["openai-responses", "azure-openai-responses"] },
    "audio-speech":     { allowedTypes: ["openai-audio", "azure-openai-audio"] },
    "image-generations": { allowedTypes: ["openai-image", "azure-openai-image"] },
    "embeddings":       { allowedTypes: ["openai", "azure-openai"] },
}

export const resolveRouteId = (pathname: string): RouteId | null => {
    if (pathname.endsWith("/chat/completions")) return "chat-completions"
    if (pathname.endsWith("/messages")) return "messages"
    if (pathname.endsWith("/responses")) return "responses"
    if (pathname.endsWith("/audio/speech")) return "audio-speech"
    if (pathname.endsWith("/images/generations")) return "image-generations"
    if (pathname.endsWith("/embeddings")) return "embeddings"
    return null
}

export const getRoutePolicy = (routeId: RouteId): RoutePolicy => {
    return ROUTE_POLICIES[routeId]
}
