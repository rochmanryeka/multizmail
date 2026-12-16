interface ZmailLogoProps {
  size?: number;
  className?: string;
}

export function ZmailLogo({ size = 28, className = 'shrink-0' }: ZmailLogoProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      {/* Top horizontal ribbon */}
      <path d="M6.5 4.5H24.5A3 3 0 0 1 24.5 10.5H6.5A3 3 0 0 1 6.5 4.5Z" fill="#4285F4" />
      {/* Bottom horizontal ribbon */}
      <path d="M7.5 21.5H25.5A3 3 0 0 1 25.5 27.5H7.5A3 3 0 0 1 7.5 21.5Z" fill="#34A853" />
      {/* Diagonal mail-flap slash */}
      <line
        x1="24.5"
        y1="7.5"
        x2="7.5"
        y2="24.5"
        stroke="#EA4335"
        strokeWidth="6"
        strokeLinecap="round"
      />
      {/* Top-right folded corner tab */}
      <path
        d="M24.5 4.5A3 3 0 0 1 26.62 9.62L23.5 12.74L19.26 8.5L22.38 5.38A3 3 0 0 1 24.5 4.5Z"
        fill="#FBBC04"
      />
      {/* Bottom-left folded corner crease */}
      <path
        d="M7.5 27.5A3 3 0 0 1 5.38 22.38L8.5 19.26L12.74 23.5L9.62 26.62A3 3 0 0 1 7.5 27.5Z"
        fill="#C5221F"
      />
    </svg>
  );
}
