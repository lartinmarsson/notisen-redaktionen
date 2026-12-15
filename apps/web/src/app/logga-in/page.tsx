import { Suspense } from "react";
import { SignIn } from "@/components/sign-in";
import { SignInFlow } from "@/components/sign-in-flow";

export const metadata = { title: "Logga in · Stringer" };

export default function Page() {
  return (
    <div className="relative isolate min-h-dvh bg-[#15140f]">
      <SignInFlow />
      <Suspense>
        <SignIn />
      </Suspense>
    </div>
  );
}
