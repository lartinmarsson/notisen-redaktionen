import { SignInFlow } from "@/components/sign-in-flow";
import { IPhonePairing } from "./pairing";

export const metadata = { title: "Stringer för iPhone", robots: { index: false, follow: false } };

export default function Page() {
  return (
    <div className="relative isolate min-h-dvh bg-[#15140f]">
      <SignInFlow decorative />
      <main className="relative flex min-h-dvh items-center justify-center px-4 pt-[max(1.25rem,env(safe-area-inset-top))] pb-[max(1.25rem,env(safe-area-inset-bottom))]">
        <IPhonePairing />
      </main>
    </div>
  );
}
