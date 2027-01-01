import { NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const revalidate = 3600;

interface TinyAsrModelEntry {
  languages: string[];
  model: string;
  version: number;
}

const HELPER_CODES = new Set(['tinylid', 'tinypar', 'silero-vad']);

export async function GET() {
  try {
    const res = await fetch('https://huggingface.co/TelegramMessenger/TinyASR/raw/main/models.json', {
      next: { revalidate: 3600 },
    });

    if (!res.ok) {
      return NextResponse.json(
        { error: `Failed to fetch TinyASR models (${res.status})` },
        { status: res.status }
      );
    }

    const entries = (await res.json()) as TinyAsrModelEntry[];
    const packs = entries.filter(
      (entry) => Array.isArray(entry.languages) && !entry.languages.every((code) => HELPER_CODES.has(code))
    );
    const helpers = entries.filter(
      (entry) => Array.isArray(entry.languages) && entry.languages.some((code) => HELPER_CODES.has(code))
    );

    return NextResponse.json({
      source: 'https://huggingface.co/TelegramMessenger/TinyASR',
      demoUrl: 'https://dkaraush.github.io/tinyasr/web/',
      totalPacks: packs.length,
      packs,
      helpers,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to reach Hugging Face';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
