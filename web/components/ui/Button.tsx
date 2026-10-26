import type { ButtonHTMLAttributes } from "react";
import { Icon, type IconName } from "./Icon";

type Variant = "primary" | "secondary" | "ghost" | "danger";

const VARIANTS: Record<Variant, string> = {
  primary: "bg-teal-700 text-white hover:bg-teal-800 shadow-sm disabled:bg-teal-700/50",
  secondary: "bg-white text-stone-800 border border-stone-300 hover:bg-stone-50 shadow-sm",
  ghost: "text-stone-700 hover:bg-stone-200/70",
  danger: "text-red-700 hover:bg-red-50 border border-red-200 bg-white",
};

interface Props extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  icon?: IconName;
  size?: "sm" | "md";
  /** Icon-only buttons still need a label for screen readers and tooltips. */
  label?: string;
}

export function Button({ variant = "secondary", icon, size = "md", label, children, className = "", ...rest }: Props) {
  const pad = children ? (size === "sm" ? "px-2.5 py-1 text-xs" : "px-3 py-1.5 text-sm") : size === "sm" ? "p-1" : "p-1.5";
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      className={`inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-600 disabled:cursor-not-allowed disabled:opacity-50 ${VARIANTS[variant]} ${pad} ${className}`}
      {...rest}
    >
      {icon && <Icon name={icon} className={size === "sm" ? "h-3.5 w-3.5" : "h-4 w-4"} />}
      {children}
    </button>
  );
}
