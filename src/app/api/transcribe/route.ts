import { NextRequest, NextResponse } from 'next/server';

export const runtime = 'nodejs';

export async function POST(request: NextRequest) {
  try {
    const providerHeader = (request.headers.get('x-provider') || '').trim().toLowerCase();
    const clientGroqKey = request.headers.get('x-groq-key')?.trim();
    const clientOpenAiKey = request.headers.get('x-openai-key')?.trim();

    const groqKey = clientGroqKey || process.env.GROQ_API_KEY?.trim();
    const openAiKey = clientOpenAiKey || process.env.OPENAI_API_KEY?.trim();

    // Auto-select Groq (free tier, super fast) whenever requested or available
    const useGroq =
      providerHeader === 'groq' ||
      (providerHeader !== 'openai' && Boolean(groqKey));

    const apiKey = useGroq ? groqKey : openAiKey;
    const endpoint = useGroq
      ? 'https://api.groq.com/openai/v1/audio/transcriptions'
      : 'https://api.openai.com/v1/audio/transcriptions';

    if (!apiKey) {
      return NextResponse.json(
        {
          error: useGroq
            ? 'No Groq API key set. Get a free key at console.groq.com and add it in Settings (or GROQ_API_KEY in Vercel).'
            : 'No OpenAI API key configured. Add it in Settings (or OPENAI_API_KEY in Vercel).',
        },
        { status: 400 }
      );
    }

    const formData = await request.formData();
    const file = formData.get('file');
    const requestedModel = String(formData.get('model') || '').trim();
    const language = String(formData.get('language') || '').trim();

    if (!(file instanceof File)) {
      return NextResponse.json({ error: 'Audio file is required.' }, { status: 400 });
    }

    const model = useGroq
      ? requestedModel.startsWith('whisper-large')
        ? requestedModel
        : 'whisper-large-v3-turbo'
      : requestedModel && !requestedModel.startsWith('whisper-large')
        ? requestedModel
        : 'whisper-1';

    const upstream = new FormData();
    upstream.append('file', file);
    upstream.append('model', model);
    if (language) {
      upstream.append('language', language);
    }
    if (useGroq || model === 'whisper-1') {
      upstream.append('response_format', 'verbose_json');
    }

    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      body: upstream,
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      return NextResponse.json(
        { error: data?.error?.message || `Upstream API error (${response.status})` },
        { status: response.status }
      );
    }

    return NextResponse.json({ ...data, provider: useGroq ? 'groq' : 'openai', model });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unexpected server error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
