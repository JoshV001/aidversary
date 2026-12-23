import type { ReactNode, SVGProps } from "react";

type MarkProps = { size?: number } & SVGProps<SVGSVGElement>;

function Svg({ size = 16, children, className = "", ...rest }: MarkProps & { children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      focusable="false"
      className={`provider-mark ${className}`.trim()}
      {...rest}
    >
      {children}
    </svg>
  );
}

/** Compact monochrome brand marks (currentColor) — no external deps. */
export function ProviderMark({ providerId, size = 16 }: { providerId: string; size?: number }) {
  switch (providerId) {
    case "openai":
      // OpenAI blossom
      return (
        <Svg size={size} className="mark-openai">
          <path d="M22.282 9.821a5.985 5.985 0 0 0-.516-4.91 6.046 6.046 0 0 0-6.51-2.9A6.065 6.065 0 0 0 4.981 4.18a5.985 5.985 0 0 0-3.998 2.9 6.046 6.046 0 0 0 .743 7.097 5.98 5.98 0 0 0 .51 4.911 6.051 6.051 0 0 0 6.515 2.9A5.985 5.985 0 0 0 13.26 24a6.056 6.056 0 0 0 5.774-4.308 5.99 5.99 0 0 0 3.997-2.9 6.056 6.056 0 0 0-.747-7.072ZM13.26 22.43a4.476 4.476 0 0 1-2.876-1.04l.141-.081 4.779-2.758a.75.75 0 0 0 .374-.64v-6.347l2.02 1.167a.07.07 0 0 1 .038.052v5.577a4.504 4.504 0 0 1-4.476 4.07ZM3.845 18.108a4.45 4.45 0 0 1-.535-3.014l.142.085 4.783 2.759a.747.747 0 0 0 .747 0l5.813-3.355v2.332l-2.021 1.167a.755.755 0 0 1-.709 0l-4.84-2.793a4.504 4.504 0 0 1-3.38.819Zm-.604-9.955a4.47 4.47 0 0 1 2.35-1.973V11.8a.749.749 0 0 0 .374.641l5.813 3.355-2.02 1.168-4.782-2.762a.75.75 0 0 1-.375-.64V8.25a4.51 4.51 0 0 1-1.36-.097Zm16.18 3.762-5.813-3.357 2.02-1.163 4.783 2.758a.75.75 0 0 1 .374.65v5.498a4.504 4.504 0 0 1-1.364 3.08V12.13a.75.75 0 0 0-.375-.641Zm2.034-3.023-.143-.085-4.78-2.752a.753.753 0 0 0-.748 0L9.964 9.41V7.076l2.021-1.166a.755.755 0 0 1 .71 0l4.84 2.792a4.494 4.494 0 0 1 .456-5.14 4.525 4.525 0 0 1 6.289-.882 4.493 4.493 0 0 1 1.477 5.642Zm-12.55 3.99 2.02-1.167 2.022 1.167v2.332l-2.02 1.168-2.022-1.168Z" />
        </Svg>
      );
    case "anthropic":
    case "claude-code":
      // Anthropic "A" mark
      return (
        <Svg size={size} className="mark-anthropic">
          <path d="M13.757 4.5h-3.514L4.5 19.5h3.355l1.42-3.79h5.45l1.42 3.79H19.5L13.757 4.5Zm-3.53 8.79 1.773-4.74 1.773 4.74H10.227Z" />
        </Svg>
      );
    case "google":
    case "gemini":
      // Gemini four-point sparkle (fits 24×24)
      return (
        <Svg size={size} className="mark-google">
          <path d="M12 3c.28 3.05 1.2 5.05 3 6.85C16.8 11.65 18.8 12.57 21.85 12.85c-3.05.28-5.05 1.2-6.85 3C13.2 17.65 12.28 19.65 12 22.7c-.28-3.05-1.2-5.05-3-6.85C7.2 14.05 5.2 13.13 2.15 12.85c3.05-.28 5.05-1.2 6.85-3C10.8 8.05 11.72 6.05 12 3Z" />
        </Svg>
      );
    case "cursor":
      // Cursor arrow / play wedge
      return (
        <Svg size={size} className="mark-cursor">
          <path d="M5.2 3.6 19.4 12 5.2 20.4V3.6Zm2.4 4.1v8.6L15.1 12 7.6 7.7Z" />
        </Svg>
      );
    case "ollama":
      // Ollama llama mark (inline monochrome)
      return (
        <Svg size={size} className="mark-ollama" viewBox="0 0 24 24">
          <path d="M12 3.1c-1.15 0-2.1.7-2.45 1.7-.28-.18-.62-.28-.98-.28-.98 0-1.78.8-1.78 1.78v1.55C5.1 8.5 4 10.15 4 12.1c0 2.98 2.42 5.4 5.4 5.4h.35v1.85c0 .8.65 1.45 1.45 1.45h1.6c.8 0 1.45-.65 1.45-1.45V17.5h.35c2.98 0 5.4-2.42 5.4-5.4 0-1.95-1.1-3.6-2.79-4.25V6.3c0-.98-.8-1.78-1.78-1.78-.36 0-.7.1-.98.28C14.1 3.8 13.15 3.1 12 3.1Zm-2.2 2.55c.33 0 .6.27.6.6v2.05h-1.2V6.25c0-.33.27-.6.6-.6Zm4.4 0c.33 0 .6.27.6.6v2.05h-1.2V6.25c0-.33.27-.6.6-.6ZM9.55 12.55a1.2 1.2 0 1 1 0 2.4 1.2 1.2 0 0 1 0-2.4Zm4.9 0a1.2 1.2 0 1 1 0 2.4 1.2 1.2 0 0 1 0-2.4Z" />
        </Svg>
      );
    case "openai-compatible":
      // Brackets = compatible API surface
      return (
        <Svg size={size} className="mark-compatible">
          <path d="M8.2 5.2 4.5 12l3.7 6.8h2.1L6.4 12 10.3 5.2H8.2Zm7.6 0h-2.1L17.6 12l-3.9 6.8h2.1L19.5 12 15.8 5.2Z" />
        </Svg>
      );
    case "local":
      // Disk / folder mark for on-disk GGUF & HF weights
      return (
        <Svg size={size} className="mark-local">
          <path d="M3.5 7.5A2.5 2.5 0 0 1 6 5h4.2l1.5 1.8H18A2.5 2.5 0 0 1 20.5 9.3v7.2A2.5 2.5 0 0 1 18 19H6A2.5 2.5 0 0 1 3.5 16.5v-9Z" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinejoin="round" />
        </Svg>
      );
    default:
      return (
        <Svg size={size}>
          <circle cx="12" cy="12" r="7.5" fill="none" stroke="currentColor" strokeWidth="1.75" />
          <path d="M9 12h6M12 9v6" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
        </Svg>
      );
  }
}

/** Compact family marks for model chips (Qwen, Llama, …) — generic hash for unknown. */
export function ModelFamilyMark({ family, size = 14 }: { family: string; size?: number }) {
  switch (family) {
    case "qwen":
      return (
        <Svg size={size} className="mark-family-qwen">
          <path d="M6 6.5h4.2l1.8 11H9.2L6 6.5Zm7.8 0H18l-3.2 11h-4.1l3.1-11Z" />
        </Svg>
      );
    case "llama":
      return (
        <Svg size={size} className="mark-family-llama">
          <path d="M7 17.5c0-4 2.2-7.5 5-7.5s5 3.5 5 7.5" fill="none" stroke="currentColor" strokeWidth="1.75" />
          <circle cx="9.2" cy="9" r="1.2" />
          <circle cx="14.8" cy="9" r="1.2" />
        </Svg>
      );
    case "mistral":
      return (
        <Svg size={size} className="mark-family-mistral">
          <path d="M5 18 9.5 6h2.2L16 18h-2.3l-.8-2.4H8.1L7.3 18H5Zm3.7-4.2h3.6L10.7 9.2 8.7 13.8Z" />
        </Svg>
      );
    case "rwkv":
      return (
        <Svg size={size} className="mark-family-rwkv">
          <path d="M5 6.5h5.2c2.2 0 3.6 1.2 3.6 3.1 0 1.4-.7 2.4-1.9 2.9L15.5 18h-2.5l-3-5.1H7.4V18H5V6.5Zm2.4 4.7h2.5c.95 0 1.5-.5 1.5-1.25S10.85 8.7 9.9 8.7H7.4v2.5Z" />
        </Svg>
      );
    case "smollm":
      return (
        <Svg size={size} className="mark-family-smollm">
          <circle cx="12" cy="12" r="6.5" fill="none" stroke="currentColor" strokeWidth="1.75" />
          <circle cx="12" cy="12" r="2.2" />
        </Svg>
      );
    case "deepseek":
      return (
        <Svg size={size} className="mark-family-deepseek">
          <path d="M4.5 12c0-4.1 3.4-7.5 7.5-7.5S19.5 7.9 19.5 12 16.1 19.5 12 19.5" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
          <circle cx="12" cy="12" r="2" />
        </Svg>
      );
    case "claude":
      return <ProviderMark providerId="anthropic" size={size} />;
    case "gemini":
      return <ProviderMark providerId="google" size={size} />;
    case "gpt":
      return <ProviderMark providerId="openai" size={size} />;
    default:
      return (
        <Svg size={size} className="mark-family-generic">
          <rect x="5" y="5" width="14" height="14" rx="3" fill="none" stroke="currentColor" strokeWidth="1.75" />
          <path d="M9 12h6" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
        </Svg>
      );
  }
}
