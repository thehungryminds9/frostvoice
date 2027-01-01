export interface TranscriptSegment {
  id: string;
  text: string;
  startSec: number;
  endSec: number;
  confidence: number | null;
  alternatives: string[];
}

export interface SavedSession {
  id: number;
  title: string;
  createdAt: string;
  language: string;
  wordCount: number;
  segments: TranscriptSegment[];
}

export interface AppSettings {
  provider: 'browser' | 'groq' | 'openai' | 'tinyasr';
  groqApiKey: string;
  apiKey: string;
  whisperModel: 'whisper-large-v3-turbo' | 'whisper-large-v3' | 'whisper-1' | 'gpt-4o-transcribe' | 'gpt-4o-mini-transcribe';
  vocabRaw: string;
}

export interface SpeechRecognitionAlternativeLike {
  transcript: string;
  confidence: number;
}

export interface SpeechRecognitionResultLike {
  readonly isFinal: boolean;
  readonly length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

export interface SpeechRecognitionEventLike extends Event {
  readonly resultIndex: number;
  readonly results: {
    readonly length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

export interface SpeechRecognitionErrorEventLike extends Event {
  readonly error: string;
}

export interface SpeechRecognitionLike extends EventTarget {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  start(): void;
  stop(): void;
}

export type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

declare global {
  interface Window {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  }
}
