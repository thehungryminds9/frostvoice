import { NextRequest, NextResponse } from 'next/server';

export const runtime = 'nodejs';

export async function POST(request: NextRequest) {
  try {
    const clientKey = request.headers.get('x-openai-key')?.trim();
    const apiKey = clientKey || process.env.OPENAI_API_KEY?.trim();

    if (!apiKey) {
      return NextResponse.json(
        {
          error:
            'No OpenAI API key configured. Add OPENAI_API_KEY to .env.local or enter your key in Settings.',
        },
        { status: 400 }
      );
    }

    const formData = await request.formData();
    const file = formData.get('file');
    const model = String(formData.get('model') || 'whisper-1');
    const language = String(formData.get('language') || '').trim();

    if (!(file instanceof File)) {
      return NextResponse.json({ error: 'Audio file is required.' }, { status: 400 });
    }

    const upstream = new FormData();
    upstream.append('file', file);
    upstream.append('model', model);
    if (language) {
      upstream.append('language', language);
    }
    if (model === 'whisper-1') {
      upstream.append('response_format', 'verbose_json');
    }

    const response = await fetch('https://api.openai.com/v1/audio/transcriptions', {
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

    return NextResponse.json(data);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unexpected server error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
