import { globalFetch } from '../globalApi.svelte'
import { getDatabase } from '../storage/database.svelte'
import type { ModelGridItem, ModelGridSource } from './modelGrid'

export type OllamaModelSource = 'local' | 'cloud'

type OllamaTagModel = {
    name?: string
    model?: string
    id?: string
    remote_model?: string
    remote_host?: string
    modified_at?: string | Date
    size?: number
    digest?: string
    details?: {
        format?: string
        family?: string
        families?: string[] | null
        parameter_size?: string
        quantization_level?: string
    }
}

function sanitizeApiKey(apiKey: string): string {
    return (apiKey ?? '').trim().replace(/[\r\n]+/g, '')
}

function parseOllamaModelsResponse(data: any): OllamaTagModel[] {
    if (!data) return []
    let parsed = data
    if (typeof parsed === 'string') {
        try {
            parsed = JSON.parse(parsed)
        } catch {
            return []
        }
    }
    if (Array.isArray(parsed?.models)) {
        return parsed.models as OllamaTagModel[]
    }
    if (Array.isArray(parsed?.data)) {
        return parsed.data.map((m: any) => ({
            name: m?.id || m?.name || '',
            model: m?.id || m?.model || '',
        }))
    }
    return []
}

export async function getOllamaModels(host: string, source: OllamaModelSource, apiKey = ''): Promise<ModelGridItem[]> {
    try {
        const cleanKey = sanitizeApiKey(apiKey)
        const normalizedHost = (host ?? '').trim().replace(/\/$/, '')
        const baseUrl = source === 'cloud'
            ? 'https://ollama.com'
            : (normalizedHost && !/^https?:\/\//i.test(normalizedHost) ? `http://${normalizedHost}` : normalizedHost)

        if (!baseUrl) return []

        const headers: Record<string, string> = {}
        if (cleanKey) {
            headers.Authorization = `Bearer ${cleanKey}`
        }

        // Force native/proxy fetch (plainFetchDeforce: true) because https://ollama.com/api/tags
        // does not emit Access-Control-Allow-Origin headers and fails under WebView Plain Fetch.
        const response = await globalFetch(`${baseUrl}/api/tags`, {
            method: 'GET',
            headers,
            interceptor: 'ollama_models',
            plainFetchDeforce: true,
        })

        let models = response.ok ? parseOllamaModelsResponse(response.data) : []

        // Fallback 1: Ollama Cloud's /api/tags is public; if auth header caused an issue, retry without Authorization
        if (models.length === 0 && source === 'cloud' && cleanKey) {
            const fallbackPublic = await globalFetch(`${baseUrl}/api/tags`, {
                method: 'GET',
                headers: {},
                interceptor: 'ollama_models',
                plainFetchDeforce: true,
            })
            if (fallbackPublic.ok) {
                models = parseOllamaModelsResponse(fallbackPublic.data)
            }
        }

        // Fallback 2: OpenAI-compatible /v1/models endpoint
        if (models.length === 0) {
            const v1Res = await globalFetch(`${baseUrl}/v1/models`, {
                method: 'GET',
                headers,
                interceptor: 'ollama_models',
                plainFetchDeforce: true,
            })
            if (v1Res.ok) {
                models = parseOllamaModelsResponse(v1Res.data)
            }
        }

        return models
            .filter((model) => Boolean(model.model || model.name || model.id))
            .map((model) => toModelGridItem(model, source))
    } catch {
        return []
    }
}

export function toModelGridItem(model: OllamaTagModel, source: OllamaModelSource): ModelGridItem {
    const id = model.model || model.name || model.id || ''
    const details = model.details
    const descriptionParts = [
        model.remote_model ? `Remote: ${model.remote_model}` : null,
        model.remote_host ? `Host: ${model.remote_host}` : null,
        details?.parameter_size,
        details?.quantization_level,
        details?.format,
        details?.family,
    ].filter(Boolean)

    return {
        id,
        displayName: model.name || id,
        providerName: source === 'cloud' ? 'Cloud' : 'Local',
        description: descriptionParts.join(' / '),
        context_length: 0,
        sortPrice: source === 'cloud' ? 1 : 0,
        prices: [],
    }
}

export const ollamaCloudModelSource: ModelGridSource = {
    label: 'Ollama Cloud',
    cacheKey: () => getDatabase().ollamaApiKey,
    fetchItems: () => getOllamaModels('', 'cloud', getDatabase().ollamaApiKey),
    modelKey: 'ollamaCloudModel',
    nameKey: 'ollamaCloudModelName',
    inputModeKey: 'ollamaInputMode',
    onModelChange: () => {
        getDatabase().ollamaModelSource = 'cloud'
    },
}
