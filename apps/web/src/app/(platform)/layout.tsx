import type { ReactNode } from "react";

/**
 * Platform route-group shell. Access is enforced by the client guard in
 * the console component and, authoritatively, by `requirePlatformAdmin`
 * on the Express API for every `/platform/*` request.
 */
export default function PlatformLayout({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
