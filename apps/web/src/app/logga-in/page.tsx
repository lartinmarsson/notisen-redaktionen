import { Suspense } from "react";
import { SignIn } from "@/components/sign-in";

export const metadata = { title: "Logga in · Redaktionen" };

export default function Page() {
  return (
    <Suspense>
      <SignIn />
    </Suspense>
  );
}
