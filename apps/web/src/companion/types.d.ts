export type CompanionCharacter = 'keep' | 'hoot' | 'halo';

export type CompanionMood =
  | 'idle'
  | 'thinking'
  | 'scanning'
  | 'backing-up'
  | 'needs-you'
  | 'alert'
  | 'all-clear'
  | 'proud'
  | 'sleepy'
  | 'curious'
  | 'concerned'
  | 'asking'
  | 'wink';

export type CompanionTone = 'light' | 'dark';

export interface CompanionMountOptions {
  character?: CompanionCharacter;
  size?: number;
  mood?: CompanionMood;
  tone?: CompanionTone;
}

export interface CompanionInstance {
  mood: (name: CompanionMood) => CompanionInstance;
  react: (name: CompanionMood, ms?: number) => CompanionInstance;
  progress: (value: number | null) => CompanionInstance;
  lookAt: (pageX: number, pageY: number) => CompanionInstance;
  attend: (on: boolean) => CompanionInstance;
  character: (name: CompanionCharacter) => CompanionInstance;
  tone: (tone: CompanionTone) => CompanionInstance;
  focus: (element: HTMLElement | null) => CompanionInstance;
  celebrate: () => CompanionInstance;
  destroy: () => void;
  state: () => {
    character: CompanionCharacter;
    mood: CompanionMood;
    tone: CompanionTone;
    progress: number | null;
  };
}

export interface KWCompanionAPI {
  VERSION: string;
  characters: CompanionCharacter[];
  moods: CompanionMood[];
  mount: (el: HTMLElement, options?: CompanionMountOptions) => CompanionInstance;
  setAll: (fn: (api: CompanionInstance) => void) => void;
  all: () => CompanionInstance[];
  svg: (
    character: CompanionCharacter,
    options?: {
      mood?: CompanionMood;
      size?: number;
      tone?: CompanionTone;
      mono?: boolean;
      color?: string;
      bg?: string;
      fit?: number;
      radius?: number;
      progress?: number | null;
      shadow?: boolean;
      small?: boolean;
    },
  ) => string;
}

declare global {
  interface Window {
    KWCompanion?: KWCompanionAPI;
  }
}

declare module './kit.js' {}
