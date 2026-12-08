"use client";

import { useRouter } from "next/navigation";
import { LoginScreen } from "../../../components/auth-screens";
import { api } from "../../../lib/api";

export default function LoginPage() {
  const router = useRouter();
  return (
    <LoginScreen
      onLogin={async (email, password) => {
        await api.login(email, password);
        router.push("/");
      }}
    />
  );
}
