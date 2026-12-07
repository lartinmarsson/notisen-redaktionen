import { Suspense } from "react";
import { SignIn } from "@/components/sign-in";
import { SignInFlow } from "@/components/sign-in-flow";

export const metadata = { title: "Logga in · Redaktionen" };

export default function Page() {
  return (
    // The picture is plain HTML from the server; the sign-in box beside it keeps its width while it loads.
    <div className="flex min-h-dvh bg-bg">
      <SignInFlow />
      <div className="flex w-full lg:w-[440px] lg:shrink-0 xl:w-[480px]">
        <Suspense>
          <SignIn />
        </Suspense>
      </div>
    </div>
  );
}
