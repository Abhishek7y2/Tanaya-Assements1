import type { ReactNode } from "react";

/**
 * Authentication route-group shell (login, future invite acceptance).
 * Authorization is enforced by the Express API on every request; this
 * layout only marks the auth boundary in the route structure.
 */
export default function AuthLayout({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
