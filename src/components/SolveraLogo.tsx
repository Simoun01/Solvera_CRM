export function SolveraEmblem({ className = 'w-9 h-9' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <circle cx="32" cy="32" r="29" fill="#FBF8F1" stroke="#0C2E3E" strokeWidth="3.5" />
      <circle cx="44" cy="19" r="5.5" fill="#C78F22" />
      <path
        d="M16 32L31 20L46 32"
        stroke="#0C2E3E"
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M21 30V41H41V30"
        stroke="#0C2E3E"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="#FFFFFF"
      />
      <rect x="28.5" y="34" width="5" height="7" rx="0.8" fill="#0C2E3E" />
      <path
        d="M7 42C16 38.5 26 40 35 43.5C43 46.5 51 44.5 57 41.5V48C50 55 41.5 59 32 59C22.5 59 14 55 7 48V42Z"
        fill="#5F7A52"
        fillOpacity="0.85"
      />
      <path
        d="M28 59C29.5 52 33 48 39 45C43 43 46.5 42.5 51 42.5"
        stroke="#0C2E3E"
        strokeWidth="3.2"
        strokeLinecap="round"
      />
    </svg>
  );
}
