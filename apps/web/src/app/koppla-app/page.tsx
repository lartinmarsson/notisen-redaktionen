import { DeviceLink } from "@/components/device-link";
import { SignInFlow } from "@/components/sign-in-flow";

export const metadata = { title: "Koppla dator · Stringer", robots: { index: false, follow: false } };

export default function Page() {
  return (
    <div className="relative isolate min-h-dvh bg-[#15140f]">
      <SignInFlow />
      <main className="relative flex min-h-dvh items-center justify-center px-4 py-5">
        <DeviceLink />
      </main>
    </div>
  );
}
