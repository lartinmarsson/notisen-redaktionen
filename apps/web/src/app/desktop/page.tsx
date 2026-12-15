import { Suspense } from "react";
import { DesktopDownloads } from "@/components/desktop-downloads";
import { SignInFlow } from "@/components/sign-in-flow";
import { Spinner } from "@/components/ui/spinner";

export const metadata = { title: "Ladda ner till desktop · Stringer" };

export default function Page() {
  return (
    <div className="relative isolate min-h-dvh bg-[#15140f]">
      <SignInFlow decorative />
      <main className="relative flex min-h-dvh items-center justify-center px-4 py-6">
        <Suspense fallback={<Spinner className="size-5 text-white" label="Laddar" />}>
          <DesktopDownloads />
        </Suspense>
      </main>
    </div>
  );
}
