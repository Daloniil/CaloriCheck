import type { SVGProps } from 'react';

interface FreeMicIconProps extends SVGProps<SVGSVGElement> {
  state?: 'idle' | 'recording';
}

/**
 * Minimalist classic microphone silhouette for Free tier.
 * States: idle (neutral), recording (subtle red recording indicator).
 */
export function FreeMicIcon({ state = 'idle', className = 'h-5 w-5', ...props }: FreeMicIconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
      {...props}
    >
      <rect x="9" y="2.5" width="6" height="11" rx="3" />
      <path d="M5.5 10.5a6.5 6.5 0 0 0 13 0" />
      <line x1="12" y1="17" x2="12" y2="21.5" />
      <line x1="8.5" y1="21.5" x2="15.5" y2="21.5" />
      {state === 'recording' && (
        <circle cx="19" cy="5" r="3" fill="#ef4444" stroke="none" className="animate-pulse" />
      )}
    </svg>
  );
}

interface ProCoachMicIconProps extends SVGProps<SVGSVGElement> {
  state?: 'idle' | 'listening' | 'thinking' | 'speaking';
}

/**
 * Branded AI-Coach microphone icon with AI sparkles & dynamic soundwave accents for Pro tier.
 * States: idle, listening, thinking, speaking.
 */
export function ProCoachMicIcon({
  state = 'idle',
  className = 'h-5 w-5',
  ...props
}: ProCoachMicIconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
      {...props}
    >
      {/* Core microphone capsule */}
      <rect x="8.5" y="3.5" width="5.5" height="9.5" rx="2.75" />
      <path d="M5.5 10.5a5.75 5.75 0 0 0 11.5 0" />
      <line x1="11.25" y1="16.25" x2="11.25" y2="20.5" />
      <line x1="8.5" y1="20.5" x2="14" y2="20.5" />

      {/* AI 4-point sparkle top-right */}
      <path
        d="M19 2.5l.65 1.85L21.5 5l-1.85.65L19 7.5l-.65-1.85L16.5 5l1.85-.65L19 2.5z"
        fill="currentColor"
        stroke="none"
        className={state === 'thinking' ? 'animate-pulse' : undefined}
      />

      {/* Dynamic soundwave arcs on the right side */}
      <path
        d="M19.2 9.5a4.2 4.2 0 0 1 0 5"
        className={
          state === 'speaking' || state === 'listening' ? 'animate-pulse' : 'opacity-80'
        }
      />
      <path
        d="M21.4 8a6.8 6.8 0 0 1 0 8"
        className={state === 'speaking' ? 'animate-pulse' : 'opacity-55'}
      />
    </svg>
  );
}
